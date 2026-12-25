import type { AnalysisRunEvent, AnalysisRunOutcome } from "@/http/wide-event.ts"

import { env } from "@/config/env.ts"
import { stdoutWideEventLog } from "@/http/wide-event-stdout.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as conversation from "@/modules/conversation/conversation.service.ts"

import type { Extraction } from "./analysis.extraction.ts"
import type { ReportStage } from "./analysis.types.ts"

import {
	EXTRACTION_VERSION,
	extractionInput,
	extractionPrompt,
	generateStructuredAnalysis,
	InvalidExtractionError,
	parseExtraction,
} from "./analysis.extraction.ts"
import { groupQuestions, synthesizeFindings } from "./analysis.grouping.ts"
import * as repository from "./analysis.repository.ts"
import { StaleAnalysisWorkerError } from "./analysis.types.ts"

const OPERATION_TIMEOUT_MS = 180_000
const MAX_OUTPUT_TOKENS = 8192
const PROVIDER_DISPATCH = 2
const CANCELLATION_INTERVAL_MS = 1000
const MAX_VECTOR_DIMENSIONS = 16_000
const PIPELINE_VERSION = 1
class OutputLimitError extends Error {}
class ConfigurationChangedError extends Error {}
class ProviderFinishError extends Error {
	constructor(readonly finishReason: string) {
		super(`Provider finished with ${finishReason}`)
	}
}
class SnapshotFailureError extends Error {
	constructor(cause: unknown) {
		super("Analysis snapshot failed", { cause })
	}
}
class SourceFailureError extends Error {
	constructor(
		readonly code: string,
		readonly retryable: boolean,
	) {
		super(code)
	}
}
type AnalysisModels = Awaited<ReturnType<typeof prepareAnalysisModels>>
type Job = { id: string; leaseToken: string }
type RunSummary = {
	stage: ReportStage
	outcome: AnalysisRunOutcome
	errorCode?: string
	errorType?: string
}
type Failure = { code: string; retryable: boolean }
function ownedJob(report: repository.StoredReport): Job {
	if (!report.leaseToken) throw new StaleAnalysisWorkerError()
	return { id: report.id, leaseToken: report.leaseToken }
}
function interrupted(error: unknown, signal: AbortSignal) {
	return signal.aborted || error instanceof StaleAnalysisWorkerError
}

export async function prepareAnalysisModels() {
	const [extraction, text, embedding] = await Promise.all([
		aiProvider.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: OPERATION_TIMEOUT_MS }),
		aiProvider.prepareBackgroundTextOperation({ role: "text", timeoutMs: OPERATION_TIMEOUT_MS }),
		aiProvider.prepareEmbeddingOperation({ background: true, timeoutMs: OPERATION_TIMEOUT_MS }),
	])
	return { extraction, text, embedding, pipelineVersion: PIPELINE_VERSION }
}
export function compatibleModels(report: repository.StoredReport, models: AnalysisModels) {
	return (
		report.extractionKey === models.extraction.key &&
		report.textKey === models.text.key &&
		report.embeddingKey === models.embedding.identity &&
		report.pipelineVersion === models.pipelineVersion
	)
}
function key(parts: Array<unknown>) {
	return new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex")
}
function errorClass(error: unknown): string {
	if (error instanceof SnapshotFailureError && error.cause instanceof Error) return error.cause.constructor.name
	return error instanceof Error ? error.constructor.name : typeof error
}
function authenticationFailure(error: unknown): boolean {
	return error instanceof aiProvider.ProviderRequestError && error.authentication
}
function finishFailure(reason: string): Failure {
	return reason === "content-filter"
		? { code: "content_filtered", retryable: false }
		: { code: "provider_failed", retryable: true }
}
function unclassifiedFailure(error: unknown): Failure {
	if (error instanceof ProviderFinishError) return finishFailure(error.finishReason)
	if (error instanceof aiProvider.ProviderContextLimitError) return { code: "context_limit", retryable: false }
	if (error instanceof OutputLimitError) return { code: "output_limit", retryable: false }
	if (error instanceof InvalidExtractionError) return { code: "invalid_output", retryable: true }
	if (error instanceof SnapshotFailureError) return { code: "snapshot_failed", retryable: false }
	return { code: "processing_failed", retryable: true }
}
function failure(error: unknown): Failure {
	if (error instanceof aiProvider.ProviderRequestError) return { code: "provider_failed", retryable: error.retryable }
	if (error instanceof SourceFailureError) return { code: error.code, retryable: error.retryable }
	if (error instanceof ConfigurationChangedError || error instanceof aiProvider.UnusableConfigurationError)
		return { code: "configuration_changed", retryable: false }
	return unclassifiedFailure(error)
}
async function bounded<T>(
	items: Array<T>,
	signal: AbortSignal,
	process: (item: T, signal: AbortSignal) => Promise<void>,
) {
	let cursor = 0
	const stop = new AbortController()
	const combined = AbortSignal.any([signal, stop.signal])
	let firstFailure: { reason: unknown } | undefined
	const worker = async () => {
		while (cursor < items.length && firstFailure === undefined) {
			try {
				combined.throwIfAborted()
				const item = items[cursor++]
				if (item !== undefined) await process(item, combined)
			} catch (reason) {
				firstFailure ??= { reason }
				stop.abort(reason)
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(PROVIDER_DISPATCH, items.length) }, worker))
	if (firstFailure !== undefined) throw firstFailure.reason
}
async function ensureSnapshot(report: repository.StoredReport, job: Job, signal: AbortSignal) {
	if (report.snapshotReady) return
	await repository.setStage(job, "snapshot")
	try {
		const cutoff = await conversation.captureAnalysisSourceInternal(
			{ agentId: report.agentId, from: report.from, until: report.until, limit: env.TALQO_ANALYSIS_MAX_CONVERSATIONS },
			async (batch) => {
				signal.throwIfAborted()
				await repository.saveSnapshotBatch(job, batch)
			},
		)
		await repository.finishSnapshot(job, cutoff)
	} catch (error) {
		if (interrupted(error, signal)) throw error
		throw new SnapshotFailureError(error)
	}
}
async function generateAnalysisText(
	report: repository.StoredReport,
	operation: AnalysisModels["text"],
	prompt: string,
	input: string,
	stage: string,
	signal: AbortSignal,
) {
	signal.throwIfAborted()
	const result = await operation.generate(
		{
			messages: [
				{ role: "system", content: prompt },
				{ role: "user", content: input },
			],
			maxOutputTokens: MAX_OUTPUT_TOKENS,
		},
		{ purpose: "analysis", reportId: report.id, agentId: report.agentId, stage },
		signal,
	)
	if (result.finishReason === "length") throw new OutputLimitError()
	if (result.finishReason !== "stop") throw new ProviderFinishError(result.finishReason)
	return result.text
}
async function extractSource(input: {
	report: repository.StoredReport
	job: Job
	source: Awaited<ReturnType<typeof repository.sources>>[number]
	models: AnalysisModels
	signal: AbortSignal
}) {
	const { report, job, source, models, signal } = input
	try {
		const cacheKey = key([source.fingerprint, EXTRACTION_VERSION, report.language, models.extraction.key])
		if (await repository.attachExtraction(job, source, cacheKey)) return
		const messages = (await repository.sourceMessages(source.id)).map(({ messageId, role, text, outcome }) => ({
			id: messageId,
			role,
			text,
			outcome,
		}))
		let extraction: Extraction = { needs: [], observations: [] }
		if (messages.some((message) => message.role === "user" && message.text.trim() !== "")) {
			extraction = await generateStructuredAnalysis(
				() =>
					generateAnalysisText(
						report,
						models.extraction,
						extractionPrompt(report.language),
						extractionInput(messages),
						"extraction",
						signal,
					),
				(output) => parseExtraction(output, messages),
			)
		}
		await repository.attachExtraction(job, source, cacheKey, extraction)
	} catch (error) {
		if (interrupted(error, signal)) throw error
		const failed = failure(error)
		await repository.failSource(job, source.id, failed.code, failed.retryable)
		if (authenticationFailure(error)) throw error
	}
}
async function requestEmbedding(
	operation: AnalysisModels["embedding"],
	normalized: string,
	report: repository.StoredReport,
	signal: AbortSignal,
) {
	return operation.embed(
		normalized,
		{ purpose: "analysis", reportId: report.id, agentId: report.agentId, stage: "embedding" },
		signal,
	)
}
function validateEmbedding(vector: Array<number>) {
	if (
		!vector.length ||
		vector.length > MAX_VECTOR_DIMENSIONS ||
		vector.some((value) => !Number.isFinite(value)) ||
		!vector.some((value) => value !== 0)
	)
		throw new InvalidExtractionError()
}
async function embedNeed(input: {
	report: repository.StoredReport
	job: Job
	need: Awaited<ReturnType<typeof repository.extractedItems>>[number]
	models: AnalysisModels
	sourceId: string
	failedConversations: Set<string>
	signal: AbortSignal
}) {
	const { report, job, need, models, sourceId, failedConversations, signal } = input
	try {
		const normalized = need.text.normalize("NFC").trim().replaceAll(/\s+/g, " ")
		const embeddingKey = key([normalized, models.embedding.identity, PIPELINE_VERSION])
		if (await repository.cachedEmbedding(report.agentId, embeddingKey)) {
			await repository.saveEmbedding(job, { itemId: need.id, key: embeddingKey })
			return
		}
		const vector = await requestEmbedding(models.embedding, normalized, report, signal)
		validateEmbedding(vector)
		await repository.saveEmbedding(job, { itemId: need.id, key: embeddingKey, vector })
	} catch (error) {
		if (interrupted(error, signal)) throw error
		const failed = failure(error)
		failedConversations.add(need.conversationId)
		await repository.failSource(job, sourceId, failed.code, failed.retryable)
		if (authenticationFailure(error)) throw error
	}
}
async function embedNeeds(input: {
	report: repository.StoredReport
	job: Job
	needs: Awaited<ReturnType<typeof repository.extractedItems>>
	models: AnalysisModels
	sources: Awaited<ReturnType<typeof repository.sources>>
	signal: AbortSignal
}) {
	const sourceOf = new Map(input.sources.map((source) => [source.conversationId, source.id]))
	const failedConversations = new Set<string>()
	await bounded(input.needs, input.signal, async (need, signal) => {
		if (failedConversations.has(need.conversationId)) return
		const sourceId = sourceOf.get(need.conversationId)
		if (!sourceId) throw new Error("Missing selected source")
		await embedNeed({
			report: input.report,
			job: input.job,
			need,
			models: input.models,
			sourceId,
			failedConversations,
			signal,
		})
	})
}
async function completedExtraction(job: Job) {
	const sources = await repository.sources(job.id)
	const failed = sources.filter((source) => source.status === "failed")
	if (!sources.some((source) => source.status === "done")) {
		throw new SourceFailureError(
			failed[0]?.error ?? "processing_failed",
			failed.some((source) => source.retryable),
		)
	}
	return failed
}
function completeRun(summary: RunSummary, stage: ReportStage, outcome: AnalysisRunOutcome, errorCode?: string) {
	summary.stage = stage
	summary.outcome = outcome
	summary.errorCode = errorCode
	summary.errorType = undefined
}
async function preparedModels(report: repository.StoredReport) {
	const models = await prepareAnalysisModels()
	if (!compatibleModels(report, models)) throw new ConfigurationChangedError()
	return models
}
async function runStages(
	report: repository.StoredReport,
	job: Job,
	sources: Awaited<ReturnType<typeof repository.sources>>,
	models: AnalysisModels,
	signal: AbortSignal,
	summary: RunSummary,
) {
	summary.stage = "extraction"
	await repository.setStage(job, summary.stage)
	await bounded(
		sources.filter((source) => source.status === "pending"),
		signal,
		(source, runSignal) => extractSource({ report, job, source, models, signal: runSignal }),
	)
	const needs = await repository.extractedItems(report.id, "question")
	await embedNeeds({ report, job, needs, models, sources, signal })
	const failed = await completedExtraction(job)
	const generateReport = (prompt: string, input: unknown, stage: "grouping" | "synthesis") =>
		generateAnalysisText(report, models.text, prompt, JSON.stringify(input), stage, signal)
	summary.stage = "grouping"
	await repository.setStage(job, summary.stage)
	const remainingNeeds = await repository.extractedItems(report.id, "question")
	const questions = await groupQuestions({
		needs: remainingNeeds,
		embeddings: await repository.needEmbeddings(report.id),
		edges: (add) => repository.neighborEdges(job, add),
		generate: generateReport,
		language: report.language,
	})
	summary.stage = "synthesis"
	await repository.setStage(job, summary.stage)
	const findings = await synthesizeFindings({
		observations: await repository.extractedItems(report.id, "finding"),
		questions,
		relations: await repository.observationNeeds(report.id),
		generate: generateReport,
		language: report.language,
	})
	const incomplete = failed.length > 0
	await repository.publish(
		job,
		[...findings, ...questions],
		incomplete,
		failed.some((source) => source.retryable),
	)
	completeRun(
		summary,
		"finished",
		incomplete ? "incomplete" : "ready",
		incomplete ? "some_conversations_failed" : undefined,
	)
}
async function executeReport(report: repository.StoredReport, job: Job, signal: AbortSignal, summary: RunSummary) {
	if (!report.snapshotReady) summary.stage = "snapshot"
	await ensureSnapshot(report, job, signal)
	const sources = await repository.sources(report.id)
	if (!sources.length) {
		await repository.publish(job, [], false, false)
		completeRun(summary, "finished", "ready")
		return
	}
	await runStages(report, job, sources, await preparedModels(report), signal, summary)
}
function ownershipWatcher(job: Job) {
	const controller = new AbortController()
	let checking = false
	const interval = setInterval(() => {
		if (checking) return
		checking = true
		void repository
			.isOwned(job)
			.then((owned) => {
				if (!owned) controller.abort(new StaleAnalysisWorkerError())
			})
			.catch(() => undefined)
			.finally(() => {
				checking = false
			})
	}, CANCELLATION_INTERVAL_MS)
	return {
		signal: controller.signal,
		stop() {
			clearInterval(interval)
			controller.abort()
		},
	}
}
async function handleRunFailure(
	report: repository.StoredReport,
	job: Job,
	signal: AbortSignal,
	summary: RunSummary,
	error: unknown,
) {
	if (interrupted(error, signal)) {
		const current = await repository.findReport(report.id).catch(() => undefined)
		const outcome = current?.status === "cancelled" ? "cancelled" : "interrupted"
		completeRun(summary, summary.stage, outcome, outcome)
		summary.errorType = errorClass(error)
		return
	}
	const failed = failure(error)
	completeRun(summary, summary.stage, "failed", failed.code)
	summary.errorType = errorClass(error)
	await repository.failReport(job, failed.code, failed.retryable)
}
async function logRun(report: repository.StoredReport, summary: RunSummary, startedAt: number) {
	const finalSources = await repository.sources(report.id).catch(() => [])
	const event: AnalysisRunEvent = {
		"analysis.report.id": report.id,
		"agent.id": report.agentId,
		"analysis.outcome": summary.outcome,
		"analysis.stage": summary.stage,
		duration_ms: Math.round(performance.now() - startedAt),
		"analysis.conversations.processed": finalSources.filter((source) => source.status === "done").length,
		"analysis.conversations.failed": finalSources.filter((source) => source.status === "failed").length,
		...(summary.errorCode !== undefined && { "error.code": summary.errorCode }),
		...(summary.errorType !== undefined && { "error.type": summary.errorType }),
	}
	try {
		stdoutWideEventLog.writeAnalysisRun(event)
	} catch {
		// Logging must never fail or delay report processing.
	}
}
export async function processReport(report: repository.StoredReport) {
	const job = ownedJob(report)
	const startedAt = performance.now()
	const summary: RunSummary = { stage: report.stage, outcome: "interrupted" }
	const ownership = ownershipWatcher(job)
	try {
		await executeReport(report, job, ownership.signal, summary)
	} catch (error) {
		await handleRunFailure(report, job, ownership.signal, summary, error)
	} finally {
		ownership.stop()
		await logRun(report, summary, startedAt)
	}
}
