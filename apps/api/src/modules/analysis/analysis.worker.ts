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
function failure(error: unknown): { code: string; retryable: boolean } {
	if (error instanceof aiProvider.ProviderContextLimitError) return { code: "context_limit", retryable: false }
	if (error instanceof OutputLimitError) return { code: "output_limit", retryable: false }
	if (error instanceof ProviderFinishError)
		return error.finishReason === "content-filter"
			? { code: "content_filtered", retryable: false }
			: { code: "provider_failed", retryable: true }
	if (error instanceof InvalidExtractionError) return { code: "invalid_output", retryable: true }
	if (error instanceof SourceFailureError) return { code: error.code, retryable: error.retryable }
	if (error instanceof SnapshotFailureError) return { code: "snapshot_failed", retryable: false }
	if (error instanceof aiProvider.ProviderRequestError) return { code: "provider_failed", retryable: error.retryable }
	if (error instanceof ConfigurationChangedError || error instanceof aiProvider.UnusableConfigurationError)
		return { code: "configuration_changed", retryable: false }
	return { code: "processing_failed", retryable: true }
}
async function bounded<T>(
	items: Array<T>,
	signal: AbortSignal,
	process: (item: T) => Promise<void>,
	stopped: () => boolean,
) {
	let cursor = 0
	await Promise.all(
		Array.from({ length: Math.min(PROVIDER_DISPATCH, items.length) }, async () => {
			while (cursor < items.length) {
				if (stopped()) return
				signal.throwIfAborted()
				const item = items[cursor++]
				if (item !== undefined) await process(item)
			}
		}),
	)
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
export async function processReport(report: repository.StoredReport) {
	const job = ownedJob(report)
	const startedAt = performance.now()
	let currentStage: ReportStage = report.stage
	let runOutcome: AnalysisRunOutcome = "interrupted"
	let errorCode: string | undefined
	let errorType: string | undefined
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
			.catch(() => controller.abort(new StaleAnalysisWorkerError()))
			.finally(() => {
				checking = false
			})
	}, CANCELLATION_INTERVAL_MS)
	const signal = controller.signal
	try {
		if (!report.snapshotReady) currentStage = "snapshot"
		await ensureSnapshot(report, job, signal)
		const sources = await repository.sources(report.id)
		if (!sources.length) {
			await repository.publish(job, [], false, false)
			currentStage = "finished"
			runOutcome = "ready"
			return
		}
		const models = await prepareAnalysisModels()
		if (!compatibleModels(report, models)) throw new ConfigurationChangedError()
		async function generate(operation: AnalysisModels["text"], prompt: string, input: string, stage: string) {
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
		currentStage = "extraction"
		await repository.setStage(job, currentStage)
		let extractionFatal: unknown
		await bounded(
			sources.filter((source) => source.status === "pending"),
			signal,
			async (source) => {
				if (extractionFatal !== undefined) return
				try {
					const cacheKey = key([source.fingerprint, EXTRACTION_VERSION, report.language, models.extraction.key])
					if (await repository.attachExtraction(job, source, cacheKey)) return
					const storedMessages = await repository.sourceMessages(source.id)
					const messages = storedMessages.map(({ messageId, role, text, outcome }) => ({
						id: messageId,
						role,
						text,
						outcome,
					}))
					let extraction: Extraction = { needs: [], observations: [] }
					if (messages.some((message) => message.role === "user" && message.text.trim() !== "")) {
						extraction = await generateStructuredAnalysis(
							() =>
								generate(models.extraction, extractionPrompt(report.language), extractionInput(messages), "extraction"),
							(output) => parseExtraction(output, messages),
						)
					}
					await repository.attachExtraction(job, source, cacheKey, extraction)
				} catch (error) {
					if (interrupted(error, signal)) throw error
					const failed = failure(error)
					await repository.failSource(job, source.id, failed.code, failed.retryable)
					if (authenticationFailure(error)) extractionFatal ??= error
				}
			},
			() => extractionFatal !== undefined,
		)
		if (extractionFatal !== undefined) throw extractionFatal
		const extracted = await repository.extractedItems(report.id, "question")
		const sourceOf = new Map(sources.map((source) => [source.conversationId, source.id]))
		const failedConversations = new Set<string>()
		let embeddingFatal: unknown
		await bounded(
			extracted,
			signal,
			async (need) => {
				if (failedConversations.has(need.conversationId) || embeddingFatal !== undefined) return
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
					const sourceId = sourceOf.get(need.conversationId)
					if (!sourceId) throw new Error("Missing selected source", { cause: error })
					failedConversations.add(need.conversationId)
					await repository.failSource(job, sourceId, failed.code, failed.retryable)
					if (authenticationFailure(error)) embeddingFatal ??= error
				}
			},
			() => embeddingFatal !== undefined,
		)
		if (embeddingFatal !== undefined) throw embeddingFatal
		const failed = await completedExtraction(job)
		const generateReport = (prompt: string, input: unknown, stage: "grouping" | "synthesis") =>
			generate(models.text, prompt, JSON.stringify(input), stage)
		currentStage = "grouping"
		await repository.setStage(job, currentStage)
		const needs = await repository.extractedItems(report.id, "question")
		const questions = await groupQuestions({
			needs,
			embeddings: await repository.needEmbeddings(report.id),
			edges: (add) => repository.neighborEdges(job, add),
			generate: generateReport,
			language: report.language,
		})
		currentStage = "synthesis"
		await repository.setStage(job, currentStage)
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
		currentStage = "finished"
		runOutcome = incomplete ? "incomplete" : "ready"
		errorCode = incomplete ? "some_conversations_failed" : undefined
		errorType = undefined
	} catch (error) {
		if (interrupted(error, signal)) {
			const current = await repository.findReport(report.id).catch(() => undefined)
			runOutcome = current?.status === "cancelled" ? "cancelled" : "interrupted"
			errorCode = runOutcome
			errorType = errorClass(error)
		} else {
			const failed = failure(error)
			runOutcome = "failed"
			errorCode = failed.code
			errorType = errorClass(error)
			await repository.failReport(job, failed.code, failed.retryable)
		}
	} finally {
		clearInterval(interval)
		controller.abort()
		const finalSources = await repository.sources(report.id).catch(() => [])
		const event: AnalysisRunEvent = {
			"analysis.report.id": report.id,
			"agent.id": report.agentId,
			"analysis.outcome": runOutcome,
			"analysis.stage": currentStage,
			duration_ms: Math.round(performance.now() - startedAt),
			"analysis.conversations.processed": finalSources.filter((source) => source.status === "done").length,
			"analysis.conversations.failed": finalSources.filter((source) => source.status === "failed").length,
			...(errorCode !== undefined && { "error.code": errorCode }),
			...(errorType !== undefined && { "error.type": errorType }),
		}
		try {
			stdoutWideEventLog.writeAnalysisRun(event)
		} catch {
			// Logging must never fail or delay report processing.
		}
	}
}
