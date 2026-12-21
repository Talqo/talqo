import type * as usage from "@/modules/usage/usage.service.ts"
import type { LanguageModelV4StreamPart, LanguageModelV4Usage } from "@ai-sdk/provider"

export type UsageRecorder = Pick<typeof usage, "startUsage" | "finishUsage">
export type UsageContext = {
	recorder: UsageRecorder
	attribution: usage.UsageAttribution
	provider: string
	model: string
	pending: Array<Promise<void>>
}

export class UsageRecordingError extends Error {
	constructor(cause: unknown) {
		super("Provider usage could not be recorded", { cause })
	}
}

export function textUsage(value: LanguageModelV4Usage): usage.ProviderUsage {
	return {
		inputTokens: value.inputTokens.total,
		outputTokens: value.outputTokens.total,
		inputTokenDetails: {
			noCacheTokens: value.inputTokens.noCache,
			cacheReadTokens: value.inputTokens.cacheRead,
			cacheWriteTokens: value.inputTokens.cacheWrite,
		},
		outputTokenDetails: { textTokens: value.outputTokens.text, reasoningTokens: value.outputTokens.reasoning },
	}
}

export async function beginUsage(context: UsageContext) {
	try {
		const id = await context.recorder.startUsage({
			...context.attribution,
			provider: context.provider,
			model: context.model,
		})
		const completion = Promise.withResolvers<void>()
		context.pending.push(completion.promise)
		void completion.promise.catch(() => undefined)
		let finalization: Promise<void> | undefined
		return (input: Parameters<UsageRecorder["finishUsage"]>[1]) => {
			// Concurrent stream-end and cancellation paths must await the same accounting write.
			finalization ??= (async () => {
				try {
					await context.recorder.finishUsage(id, input)
				} catch (cause) {
					console.error("ai-provider.usage.failed", {
						purpose: context.attribution.purpose,
						provider: context.provider,
					})
					throw new UsageRecordingError(cause)
				}
			})()
			void finalization.then(completion.resolve, completion.reject)
			return finalization
		}
	} catch (cause) {
		throw new UsageRecordingError(cause)
	}
}

export function captureUsageStream(
	stream: ReadableStream<LanguageModelV4StreamPart>,
	finish: Awaited<ReturnType<typeof beginUsage>>,
	inputText: string,
	signal: AbortSignal,
): ReadableStream<LanguageModelV4StreamPart> {
	const reader = stream.getReader()
	let outputText = ""
	let failed = false
	const incomplete = () =>
		finish({
			outcome: signal.aborted ? "cancelled" : "failed",
			...(outputText.length > 0 && { result: { inputText, outputText } }),
		})
	async function capturePart(value: LanguageModelV4StreamPart) {
		if (value.type === "text-delta" || value.type === "reasoning-delta") outputText += value.delta
		if (value.type === "tool-call") outputText += value.input
		if (value.type === "error") failed = true
		if (value.type === "finish")
			await finish({
				outcome: failed ? "failed" : "completed",
				result: { inputText, outputText, usage: textUsage(value.usage) },
			})
	}
	return new ReadableStream<LanguageModelV4StreamPart>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read()
				if (done) {
					await incomplete()
					controller.close()
					return
				}
				await capturePart(value)
				controller.enqueue(value)
			} catch (error) {
				try {
					await incomplete()
				} finally {
					controller.error(error)
				}
			}
		},
		async cancel(reason) {
			try {
				await reader.cancel(reason)
			} finally {
				await incomplete()
			}
		},
	})
}
