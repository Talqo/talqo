import type { EmbeddingModelV4, LanguageModelV4, SharedV4ProviderOptions } from "@ai-sdk/provider"

import { HTTP_STATUS } from "@/http/status.ts"
import { APICallError } from "@ai-sdk/provider"
import { generateText, RetryError } from "ai"

import type { createAdmission } from "./ai-provider.admission.ts"
import type { DiscoveryRequest, ReasoningCapabilities } from "./ai-provider.discovery.ts"
import type { AiProviderId } from "./ai-provider.registry.ts"

import { createProviderModel } from "./ai-provider.models.ts"

const portableEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
const UNSUPPORTED_REASONING_EFFORT = "talqo-probe-effort"
const REASONING_PROBE_OUTPUT_TOKENS = 64
const MAX_ERROR_CAUSE_DEPTH = 3
const MAX_REASONING_LEVELS = 16
const REASONING_VALUES_PATTERNS = [
	/\b(?:supported|valid|allowed|permitted)\s+values?\s*(?:are\s*:?|is\s*:?|:)\s*([^.;\n]+)/i,
	/\b(?:must|should|expected)(?:\s+to)?\s+be\s+one\s+of\s*:?\s*([^.;\n]+)/i,
	/\bone\s+of\s*:\s*([^.;\n]+)/i,
]
const REASONING_PARAMETER_PATTERN = /reasoning[_-]?effort|\bthinking\b|\beffort\b/i
const UNSUPPORTED_REASONING_PATTERN =
	/unsupported|not supported|does(?:n't| not) support|not available|unknown parameter|unrecognized/i
const REASONING_LEVEL_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/i
const CUSTOM_REASONING_PROVIDERS: ReadonlySet<AiProviderId> = new Set([
	"openai",
	"azure",
	"openai-compatible",
	"amazon-bedrock",
])

export function canProbeReasoning(providerId: AiProviderId): boolean {
	return CUSTOM_REASONING_PROVIDERS.has(providerId)
}

function errorTexts(error: unknown, depth = 0): Array<string> {
	if (depth > MAX_ERROR_CAUSE_DEPTH || !(error instanceof Error)) return []
	const texts = [error.message]
	if (APICallError.isInstance(error)) {
		if (error.responseBody) texts.push(error.responseBody)
		if (error.data) texts.push(JSON.stringify(error.data))
	}
	if (error.cause) texts.push(...errorTexts(error.cause, depth + 1))
	return texts
}

function isReasoningError(error: unknown): boolean {
	if (APICallError.isInstance(error) && error.statusCode !== HTTP_STATUS.BAD_REQUEST) return false
	return errorTexts(error).some((text) =>
		REASONING_PARAMETER_PATTERN.test(text.replaceAll(UNSUPPORTED_REASONING_EFFORT, "")),
	)
}

function levelsFromText(text: string): Array<string> {
	const values = REASONING_VALUES_PATTERNS.map((pattern) => text.match(pattern)?.[1]).find(Boolean)
	if (!values) return []
	const levels = values
		.split(/,|\band\b|\bor\b/i)
		.map((value) => value.trim().replaceAll(/^[["'`\s]+|[\]"'`\s]+$/g, ""))
		.filter((value) => REASONING_LEVEL_PATTERN.test(value) && value !== UNSUPPORTED_REASONING_EFFORT)
	return [...new Set(levels)].slice(0, MAX_REASONING_LEVELS)
}

export function reasoningLevelsFromError(error: unknown): Array<string> {
	if (!isReasoningError(error)) return []
	for (const text of errorTexts(error)) {
		const levels = levelsFromText(text)
		if (levels.length) return levels
	}
	return []
}

function rejectsReasoning(error: unknown): boolean {
	if (!isReasoningError(error)) return false
	return errorTexts(error).some((text) =>
		UNSUPPORTED_REASONING_PATTERN.test(text.replaceAll(UNSUPPORTED_REASONING_EFFORT, "")),
	)
}

export type ReasoningProbe = (
	input: DiscoveryRequest & { modelId: string; signal: AbortSignal },
) => Promise<ReasoningCapabilities>

export const probeReasoning: ReasoningProbe = async (input) => {
	const model = createProviderModel({
		authMode: input.authMode,
		credentials: input.credentials,
		modelId: input.modelId,
		providerId: input.providerId,
		role: "text",
		settings: input.settings,
	})
	try {
		await generateText({
			model,
			prompt: "hi",
			maxOutputTokens: REASONING_PROBE_OUTPUT_TOKENS,
			maxRetries: 0,
			abortSignal: input.signal,
			providerOptions: nativeReasoning[input.providerId](UNSUPPORTED_REASONING_EFFORT),
		})
	} catch (error) {
		const levels = reasoningLevelsFromError(error)
		if (levels.length) return { support: "supported", levels }
		if (rejectsReasoning(error)) return { support: "unsupported", levels: [] }
	}
	return { support: "unknown", levels: [] }
}

export function isProviderContextLimit(error: unknown): boolean {
	if (
		APICallError.isInstance(error) &&
		(error.statusCode === HTTP_STATUS.BAD_REQUEST || error.statusCode === HTTP_STATUS.PAYLOAD_TOO_LARGE)
	) {
		return /context[_ -]?(?:length|window|limit)|maximum context|input.+too (?:large|long)|prompt is too long|exceeds the maximum.+token|too many tokens/i.test(
			[error.message, error.responseBody, JSON.stringify(error.data)].join(" "),
		)
	}
	if (RetryError.isInstance(error)) return error.errors.some(isProviderContextLimit)
	if (error instanceof Error && error.cause) return isProviderContextLimit(error.cause)
	return false
}

const nativeReasoning: Record<AiProviderId, (effort: string) => SharedV4ProviderOptions> = {
	openai: (reasoningEffort) => ({ openai: { reasoningEffort } }),
	azure: (reasoningEffort) => ({ azure: { reasoningEffort } }),
	"openai-compatible": (reasoningEffort) => ({ "openai-compatible": { reasoningEffort } }),
	anthropic: (effort) => ({ anthropic: { effort } }),
	google: (thinkingLevel) => ({ google: { thinkingConfig: { thinkingLevel } } }),
	mistral: (reasoningEffort) => ({ mistral: { reasoningEffort } }),
	"amazon-bedrock": (effort) => ({ bedrock: { additionalModelRequestFields: { output_config: { effort } } } }),
}

export function reasoningOptions(
	provider: AiProviderId,
	effort: string | null,
): {
	reasoning?: (typeof portableEfforts)[number]
	providerOptions?: SharedV4ProviderOptions
} {
	if (effort === null) return {}
	const portable = portableEfforts.find((value) => value === effort)
	return portable ? { reasoning: portable } : { providerOptions: nativeReasoning[provider](effort) }
}

type Admission = ReturnType<typeof createAdmission>
type AdmissionContext = { admission: Admission; connectionId: string; signal: AbortSignal; background?: boolean }

function admittedStream<T>(stream: ReadableStream<T>, release: () => void, signal: AbortSignal): ReadableStream<T> {
	const reader = stream.getReader()
	const abort = () => {
		void reader.cancel(signal.reason).catch(() => undefined)
		finish()
	}
	const finish = () => {
		signal.removeEventListener("abort", abort)
		release()
	}
	signal.addEventListener("abort", abort, { once: true })
	if (signal.aborted) abort()
	return new ReadableStream<T>({
		async pull(controller) {
			try {
				const result = await reader.read()
				if (result.done) {
					finish()
					controller.close()
				} else controller.enqueue(result.value)
			} catch (error) {
				finish()
				controller.error(error)
			}
		},
		async cancel(reason) {
			try {
				await reader.cancel(reason)
			} finally {
				finish()
			}
		},
	})
}

export function admittedTextModel(model: LanguageModelV4, context: AdmissionContext): LanguageModelV4 {
	return {
		specificationVersion: model.specificationVersion,
		provider: model.provider,
		modelId: model.modelId,
		supportedUrls: model.supportedUrls,
		async doGenerate(options) {
			const release = await context.admission.acquire(context.connectionId, context.signal, context.background)
			try {
				context.signal.throwIfAborted()
				return await model.doGenerate({ ...options, abortSignal: context.signal })
			} finally {
				release()
			}
		},
		async doStream(options) {
			const release = await context.admission.acquire(context.connectionId, context.signal, context.background)
			try {
				context.signal.throwIfAborted()
				const result = await model.doStream({ ...options, abortSignal: context.signal })
				return { ...result, stream: admittedStream(result.stream, release, context.signal) }
			} catch (error) {
				release()
				throw error
			}
		},
	}
}

export function admittedEmbeddingModel(model: EmbeddingModelV4, context: AdmissionContext): EmbeddingModelV4 {
	return {
		specificationVersion: model.specificationVersion,
		provider: model.provider,
		modelId: model.modelId,
		maxEmbeddingsPerCall: model.maxEmbeddingsPerCall,
		supportsParallelCalls: model.supportsParallelCalls,
		async doEmbed(options) {
			const release = await context.admission.acquire(context.connectionId, context.signal, context.background)
			try {
				context.signal.throwIfAborted()
				return await model.doEmbed({ ...options, abortSignal: context.signal })
			} finally {
				release()
			}
		},
	}
}
