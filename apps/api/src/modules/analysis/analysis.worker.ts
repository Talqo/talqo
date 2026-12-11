import { env } from "@/config/env.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as conversation from "@/modules/conversation/conversation.service.ts"
import * as usage from "@/modules/usage/usage.service.ts"

import type { Extraction } from "./analysis.extraction.ts"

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
function failure(error: unknown) {
	if (error instanceof aiProvider.ProviderContextLimitError) return { code: "context_limit", retryable: false }
	if (error instanceof OutputLimitError) return { code: "output_limit", retryable: false }
	if (error instanceof InvalidExtractionError) return { code: "invalid_output", retryable: true }
	if (error instanceof aiProvider.ProviderRequestError) return { code: "provider_failed", retryable: error.retryable }
	return { code: "processing_failed", retryable: true }
}
async function bounded<T>(items: Array<T>, signal: AbortSignal, process: (item: T) => Promise<void>) {
	let cursor = 0
	await Promise.all(
		Array.from({ length: Math.min(PROVIDER_DISPATCH, items.length) }, async () => {
			while (cursor < items.length) {
				signal.throwIfAborted()
				const item = items[cursor++]
				if (item !== undefined) await process(item)
			}
		}),
	)
}
async function ensureSnapshot(report: repository.StoredReport, job: Job, signal: AbortSignal) {
	if (report.snapshotReady) return true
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
		return true
	} catch (error) {
		if (interrupted(error, signal)) throw error
		await repository.failReport(job, "snapshot_failed", false)
		return false
	}
}
async function requestEmbedding(
	operation: AnalysisModels["embedding"],
	normalized: string,
	report: repository.StoredReport,
	signal: AbortSignal,
) {
	const call = {
		id: crypto.randomUUID(),
		reportId: report.id,
		agentId: report.agentId,
		stage: "embedding",
		provider: operation.provider,
		model: operation.model,
	}
	await usage.recordAnalysisUsage({ ...call, outcome: "running" })
	try {
		const result = await operation.embedWithUsage(normalized, signal)
		await usage.recordAnalysisUsage({
			...call,
			provider: result.provider,
			model: result.model,
			outcome: "completed",
			result: { inputText: normalized, outputText: "", usage: result.usage },
		})
		return result.embedding
	} catch (error) {
		await usage.recordAnalysisUsage({ ...call, outcome: signal.aborted ? "cancelled" : "failed" })
		throw error
	}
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
async function prepareCompatibleModels(report: repository.StoredReport, job: Job) {
	try {
		const models = await prepareAnalysisModels()
		if (!compatibleModels(report, models)) throw new Error("Configuration changed")
		return models
	} catch {
		await repository.failReport(job, "configuration_changed", false)
		return null
	}
}
async function completedExtraction(job: Job) {
	const sources = await repository.sources(job.id)
	const failed = sources.filter((source) => source.status === "failed")
	if (!sources.some((source) => source.status === "done")) {
		await repository.failReport(
			job,
			failed[0]?.error ?? "processing_failed",
			failed.some((source) => source.retryable),
		)
		return null
	}
	return failed
}
export async function processReport(report: repository.StoredReport) {
	const job = ownedJob(report)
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
		if (!(await ensureSnapshot(report, job, signal))) return
		const sources = await repository.sources(report.id)
		if (!sources.length) {
			await repository.publish(job, [], false, false)
			return
		}
		const models = await prepareCompatibleModels(report, job)
		if (!models) return
		async function generate(operation: AnalysisModels["text"], prompt: string, input: string, stage: string) {
			signal.throwIfAborted()
			const call = {
				id: crypto.randomUUID(),
				reportId: report.id,
				agentId: report.agentId,
				stage,
				provider: operation.provider,
				model: operation.model,
			}
			await usage.recordAnalysisUsage({ ...call, outcome: "running" })
			try {
				const result = await operation.generate(
					{
						messages: [
							{ role: "system", content: prompt },
							{ role: "user", content: input },
						],
						maxOutputTokens: MAX_OUTPUT_TOKENS,
					},
					signal,
				)
				await usage.recordAnalysisUsage({
					...call,
					outcome: result.finishReason === "stop" ? "completed" : "failed",
					result: { inputText: prompt + input, outputText: result.text, usage: result.usage },
				})
				if (result.finishReason !== "stop") throw new OutputLimitError()
				return result.text
			} catch (error) {
				if (!(error instanceof OutputLimitError))
					await usage.recordAnalysisUsage({ ...call, outcome: signal.aborted ? "cancelled" : "failed" })
				throw error
			}
		}
		await repository.setStage(job, "extraction")
		await bounded(
			sources.filter((source) => source.status === "pending"),
			signal,
			async (source) => {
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
					if (messages.some((message) => message.role === "user" && message.text.trim())) {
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
				}
			},
		)
		const extracted = await repository.extractedItems(report.id, "question")
		const sourceOf = new Map(sources.map((source) => [source.conversationId, source.id]))
		const failedConversations = new Set<string>()
		await bounded(extracted, signal, async (need) => {
			if (failedConversations.has(need.conversationId)) return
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
			}
		})
		const failed = await completedExtraction(job)
		if (!failed) return
		const generateReport = (prompt: string, input: unknown, stage: "grouping" | "synthesis") =>
			generate(models.text, prompt, JSON.stringify(input), stage)
		await repository.setStage(job, "grouping")
		const needs = await repository.extractedItems(report.id, "question")
		const questions = await groupQuestions({
			needs,
			embeddings: await repository.needEmbeddings(report.id),
			edges: (add) => repository.neighborEdges(job, add),
			generate: generateReport,
			language: report.language,
		})
		await repository.setStage(job, "synthesis")
		const findings = await synthesizeFindings({
			observations: await repository.extractedItems(report.id, "finding"),
			questions,
			relations: await repository.observationNeeds(report.id),
			generate: generateReport,
			language: report.language,
		})
		await repository.publish(
			job,
			[...findings, ...questions],
			failed.length > 0,
			failed.some((source) => source.retryable),
		)
	} catch (error) {
		if (!interrupted(error, signal)) {
			const failed = failure(error)
			await repository.failReport(job, failed.code, failed.retryable)
		}
	} finally {
		clearInterval(interval)
		controller.abort()
	}
}
