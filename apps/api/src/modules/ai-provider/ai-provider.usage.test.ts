import type { LanguageModelV4StreamPart } from "@ai-sdk/provider"

import { expect, it, mock } from "bun:test"

import { beginUsage, captureUsageStream } from "./ai-provider.usage.ts"

it("preserves reported consumption when a provider emits an error before its final usage", async () => {
	const finishUsage = mock(async () => {})
	const finish = await beginUsage({
		attribution: { purpose: "configuration" },
		provider: "test",
		model: "test",
		pending: [],
		recorder: { startUsage: async () => "request", finishUsage },
	})
	const parts: Array<LanguageModelV4StreamPart> = [
		{ type: "reasoning-delta", id: "reasoning", delta: "Thinking" },
		{ type: "text-delta", id: "answer", delta: "Partial" },
		{ type: "error", error: new Error("Provider failed") },
		{
			type: "finish",
			finishReason: { unified: "error", raw: undefined },
			usage: {
				inputTokens: { total: 11, noCache: 11, cacheRead: undefined, cacheWrite: undefined },
				outputTokens: { total: 5, text: 3, reasoning: 2 },
			},
		},
	]
	const source = new ReadableStream<LanguageModelV4StreamPart>({
		start(controller) {
			for (const part of parts) controller.enqueue(part)
			controller.close()
		},
	})
	const stream = captureUsageStream(source, finish, "Question", new AbortController().signal)
	expect(await Array.fromAsync(stream)).toEqual(parts)
	expect(finishUsage).toHaveBeenCalledTimes(1)
	expect(finishUsage).toHaveBeenCalledWith("request", {
		outcome: "failed",
		result: {
			inputText: "Question",
			outputText: "ThinkingPartial",
			usage: {
				inputTokens: 11,
				outputTokens: 5,
				inputTokenDetails: { noCacheTokens: 11, cacheReadTokens: undefined, cacheWriteTokens: undefined },
				outputTokenDetails: { textTokens: 3, reasoningTokens: 2 },
			},
		},
	})
})
