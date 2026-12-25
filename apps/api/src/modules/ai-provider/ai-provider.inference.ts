import type { EmbeddingModelV4, LanguageModelV4, SharedV4ProviderOptions } from "@ai-sdk/provider"

import { HTTP_STATUS } from "@/http/status.ts"
import { APICallError } from "@ai-sdk/provider"
import { RetryError } from "ai"

import type { createAdmission } from "./ai-provider.admission.ts"
import type { AiProviderId } from "./ai-provider.registry.ts"
import type { UsageContext } from "./ai-provider.usage.ts"

import { beginUsage, captureUsageStream, textUsage } from "./ai-provider.usage.ts"

const portableEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const

function isApiContextLimit(error: APICallError): boolean {
	return (
		(error.statusCode === HTTP_STATUS.BAD_REQUEST || error.statusCode === HTTP_STATUS.PAYLOAD_TOO_LARGE) &&
		/context[_ -]?(?:length|window|limit)|maximum context|input.+too (?:large|long)|prompt is too long|exceeds the maximum.+token|too many tokens/i.test(
			[error.message, error.responseBody, JSON.stringify(error.data)].join(" "),
		)
	)
}

export function isProviderContextLimit(error: unknown): boolean {
	if (APICallError.isInstance(error) && isApiContextLimit(error)) return true
	if (RetryError.isInstance(error)) return error.errors.some(isProviderContextLimit)
	if (error instanceof Error && error.cause != null) return isProviderContextLimit(error.cause)
	return false
}

const nativeReasoning: Record<AiProviderId, (effort: string) => SharedV4ProviderOptions> = {
	openai: (reasoningEffort) => ({ openai: { reasoningEffort } }),
	azure: (reasoningEffort) => ({ azure: { reasoningEffort } }),
	"openai-compatible": (reasoningEffort) => ({ "openai-compatible": { reasoningEffort } }),
	"opencode-go": (reasoningEffort) => ({ "opencode-go": { reasoningEffort } }),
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
export function isRetryableProviderError(error: unknown): boolean {
	if (APICallError.isInstance(error)) return error.isRetryable
	if (RetryError.isInstance(error)) return error.errors.some(isRetryableProviderError)
	return true
}
export function isProviderAuthenticationError(error: unknown): boolean {
	if (APICallError.isInstance(error)) {
		return error.statusCode === HTTP_STATUS.UNAUTHORIZED || error.statusCode === HTTP_STATUS.FORBIDDEN
	}
	if (RetryError.isInstance(error)) return error.errors.some(isProviderAuthenticationError)
	if (error instanceof Error && error.cause != null) return isProviderAuthenticationError(error.cause)
	return false
}
type AdmissionContext = {
	admission: Admission
	connectionId: string
	signal: AbortSignal
	background?: boolean
	usage: UsageContext
}

function admittedStream<T>(stream: ReadableStream<T>, release: () => void, signal: AbortSignal): ReadableStream<T> {
	const reader = stream.getReader()
	let cancellation: Promise<void> | undefined
	const abort = () => {
		cancellation ??= reader.cancel(signal.reason)
		// The stream's pull/cancel path observes the rejection.
		void cancellation.then(finish, finish)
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
					await cancellation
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
				await (cancellation ?? reader.cancel(reason))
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
				const finish = await beginUsage(context.usage)
				try {
					const result = await model.doGenerate({ ...options, abortSignal: context.signal })
					await finish({
						outcome: "completed",
						result: {
							inputText: JSON.stringify([options.prompt, options.tools]),
							outputText: JSON.stringify(result.content),
							usage: textUsage(result.usage),
						},
					})
					return result
				} catch (error) {
					await finish({ outcome: context.signal.aborted ? "cancelled" : "failed" })
					throw error
				}
			} finally {
				release()
			}
		},
		async doStream(options) {
			const release = await context.admission.acquire(context.connectionId, context.signal, context.background)
			try {
				context.signal.throwIfAborted()
				const finish = await beginUsage(context.usage)
				try {
					const result = await model.doStream({ ...options, abortSignal: context.signal })
					const stream = captureUsageStream(
						result.stream,
						finish,
						JSON.stringify([options.prompt, options.tools]),
						context.signal,
					)
					return { ...result, stream: admittedStream(stream, release, context.signal) }
				} catch (error) {
					await finish({ outcome: context.signal.aborted ? "cancelled" : "failed" })
					throw error
				}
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
				const finish = await beginUsage(context.usage)
				try {
					const result = await model.doEmbed({ ...options, abortSignal: context.signal })
					await finish({
						outcome: "completed",
						result: {
							inputText: options.values.join("\n"),
							outputText: "",
							usage: { inputTokens: result.usage?.tokens, outputTokens: 0 },
						},
					})
					return result
				} catch (error) {
					await finish({ outcome: context.signal.aborted ? "cancelled" : "failed" })
					throw error
				}
			} finally {
				release()
			}
		},
	}
}
