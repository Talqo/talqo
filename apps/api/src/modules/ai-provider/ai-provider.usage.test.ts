import type { LanguageModelV4StreamPart } from "@ai-sdk/provider"

import { expect, it, mock, spyOn } from "bun:test"

import type { UsageRecorder } from "./ai-provider.usage.ts"

import { beginUsage, captureUsageStream } from "./ai-provider.usage.ts"

const COMPLETED_PARTS: Array<LanguageModelV4StreamPart> = [
	{ type: "text-delta", id: "answer", delta: "Done" },
	{
		type: "finish",
		finishReason: { unified: "stop", raw: undefined },
		usage: {
			inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
			outputTokens: { total: 1, text: 1, reasoning: undefined },
		},
	},
]
function usageFinish(finishUsage: UsageRecorder["finishUsage"]) {
	return beginUsage({
		attribution: { purpose: "configuration" },
		provider: "test",
		model: "test",
		pending: [],
		recorder: { startUsage: async () => "request", finishUsage },
	})
}
function capturedStream(parts: Array<LanguageModelV4StreamPart>, finish: Awaited<ReturnType<typeof usageFinish>>) {
	const source = new ReadableStream<LanguageModelV4StreamPart>({
		start(controller) {
			for (const part of parts) controller.enqueue(part)
			controller.close()
		},
	})
	return captureUsageStream(source, finish, "Question", new AbortController().signal)
}

it("preserves reported consumption when a provider emits an error before its final usage", async () => {
	const finishUsage = mock(async () => {})
	const finish = await usageFinish(finishUsage)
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
	expect(await Array.fromAsync(capturedStream(parts, finish))).toEqual(parts)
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

it("retries a failed usage finalization without failing the completed stream", async () => {
	let calls = 0
	const finishUsage = mock(async () => {
		calls += 1
		if (calls === 1) throw new Error("Database unavailable")
	})
	const finish = await usageFinish(finishUsage)
	expect(await Array.fromAsync(capturedStream(COMPLETED_PARTS, finish))).toEqual(COMPLETED_PARTS)
	expect(finishUsage.mock.calls.length).toBeGreaterThan(1)
	expect(finishUsage).toHaveBeenCalledWith("request", {
		outcome: "completed",
		result: {
			inputText: "Question",
			outputText: "Done",
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				inputTokenDetails: { noCacheTokens: 1, cacheReadTokens: undefined, cacheWriteTokens: undefined },
				outputTokenDetails: { textTokens: 1, reasoningTokens: undefined },
			},
		},
	})
})

it("logs a persistent usage finalization failure after retries and resolves the stream", async () => {
	const finishUsage = mock(async () => {
		throw new Error("Database unavailable")
	})
	const consoleError = spyOn(console, "error").mockImplementation(() => undefined)
	try {
		const finish = await usageFinish(finishUsage)
		expect(await Array.fromAsync(capturedStream(COMPLETED_PARTS, finish))).toEqual(COMPLETED_PARTS)
		expect(finishUsage.mock.calls.length).toBeGreaterThan(1)
		expect(consoleError).toHaveBeenCalledWith(
			"ai-provider.usage.failed",
			expect.objectContaining({
				purpose: "configuration",
				provider: "test",
				errorType: "Error",
			}),
		)
	} finally {
		consoleError.mockRestore()
	}
})
