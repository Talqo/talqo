import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider"

import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createAzure } from "@ai-sdk/azure"
import { createGoogle } from "@ai-sdk/google"
import { createMistral } from "@ai-sdk/mistral"
import { createOpenAI } from "@ai-sdk/openai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { APICallError } from "@ai-sdk/provider"
import { generateText, RetryError } from "ai"
import { describe, expect, it } from "bun:test"

import type { AiProviderId } from "./ai-provider.registry.ts"

import { createAdmission } from "./ai-provider.admission.ts"
import {
	admittedTextModel,
	isProviderContextLimit,
	probeReasoning,
	reasoningLevelsFromError,
	reasoningOptions,
} from "./ai-provider.inference.ts"

type Transport = (input: string | Request | URL, init?: RequestInit) => Promise<Response>
function transport(handler: Transport): typeof fetch {
	return Object.assign(handler, { preconnect: globalThis.fetch.preconnect })
}
const adapters: Array<{
	provider: AiProviderId
	make: (fetch: typeof globalThis.fetch) => LanguageModelV4
	acceptsCustom: boolean
}> = [
	{
		provider: "amazon-bedrock",
		make: (fetch) =>
			createAmazonBedrock({ region: "us-east-1", accessKeyId: "test", secretAccessKey: "test", fetch })(
				"anthropic.claude-opus-4-6-v1",
			),
		acceptsCustom: true,
	},
	{ provider: "openai", make: (fetch) => createOpenAI({ apiKey: "test", fetch })("gpt-5"), acceptsCustom: true },
	{
		provider: "azure",
		make: (fetch) => createAzure({ apiKey: "test", resourceName: "test", fetch })("gpt-5"),
		acceptsCustom: true,
	},
	{
		provider: "openai-compatible",
		make: (fetch) =>
			createOpenAICompatible({ name: "openai-compatible", apiKey: "test", baseURL: "https://test.invalid", fetch })(
				"model",
			),
		acceptsCustom: true,
	},
	{
		provider: "anthropic",
		make: (fetch) => createAnthropic({ apiKey: "test", fetch })("claude-opus-4-6"),
		acceptsCustom: false,
	},
	{
		provider: "google",
		make: (fetch) => createGoogle({ apiKey: "test", fetch })("gemini-3-pro-preview"),
		acceptsCustom: false,
	},
	{
		provider: "mistral",
		make: (fetch) => createMistral({ apiKey: "test", fetch })("magistral-medium-latest"),
		acceptsCustom: false,
	},
]
function rejectedResponse() {
	return Response.json({ error: { message: "Controlled rejection", type: "invalid_request_error" } }, { status: 400 })
}
const rejection = (statusCode: number, message: string) =>
	new APICallError({ message, statusCode, url: "https://test.invalid", requestBodyValues: {} })
function completion() {
	return Response.json({
		id: "test",
		object: "chat.completion",
		created: 1,
		model: "model",
		choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
		usage: { prompt_tokens: 1, completion_tokens: 1 },
	})
}

describe("reasoning encoding", () => {
	it.each(adapters)(
		"$provider forwards custom effort or rejects it before inference",
		async ({ provider, make, acceptsCustom }) => {
			let body: unknown
			const model = make(
				transport(async (_request, init) => {
					if (typeof init?.body !== "string") throw new Error("Expected JSON")
					body = JSON.parse(init.body) as unknown
					return rejectedResponse()
				}),
			)
			await expect(
				generateText({ model, prompt: "Hello", maxRetries: 0, ...reasoningOptions(provider, "custom-effort") }),
			).rejects.toThrow()
			if (acceptsCustom) expect(JSON.stringify(body)).toContain("custom-effort")
			else expect(body).toBeUndefined()
		},
	)
	it.each(adapters)("$provider honors portable effort and omits the default override", async ({ provider, make }) => {
		const bodies: Array<unknown> = []
		const model = make(
			transport(async (_request, init) => {
				if (typeof init?.body !== "string") throw new Error("Expected JSON")
				bodies.push(JSON.parse(init.body) as unknown)
				return rejectedResponse()
			}),
		)
		for (const effort of [null, "high"]) {
			await expect(
				generateText({ model, prompt: "Hello", maxRetries: 0, ...reasoningOptions(provider, effort) }),
			).rejects.toThrow()
		}
		expect(bodies).toHaveLength(2)
		expect(JSON.stringify(bodies[0])).not.toContain('"high"')
		expect(JSON.stringify(bodies[1])).toContain('"high"')
	})
})

describe("provider error classification", () => {
	it("recognizes context overflow inside exhausted SDK retries and causal wrappers", () => {
		const overflow = new APICallError({
			message: "request failed",
			url: "https://test.invalid",
			requestBodyValues: {},
			statusCode: 400,
			responseBody: "maximum context length exceeded",
		})
		const retry = new RetryError({
			message: "exhausted",
			reason: "maxRetriesExceeded",
			errors: [new Error("temporary"), overflow],
		})
		expect(isProviderContextLimit(retry)).toBe(true)
		expect(isProviderContextLimit(new Error("wrapped", { cause: retry }))).toBe(true)
		expect(
			isProviderContextLimit(
				new APICallError({
					message: "input too long",
					url: "https://test.invalid",
					requestBodyValues: {},
					statusCode: 413,
				}),
			),
		).toBe(true)
	})
	it("does not turn unrelated provider errors or quota responses into context failures", () => {
		expect(isProviderContextLimit(rejection(429, "context length quota"))).toBe(false)
		expect(isProviderContextLimit(rejection(400, "invalid credentials"))).toBe(false)
		expect(isProviderContextLimit(new Error("unreachable"))).toBe(false)
		expect(isProviderContextLimit(null)).toBe(false)
	})
})

describe("inference admission", () => {
	it("cancels an unconsumed provider stream on abort and frees its slot", async () => {
		const admission = createAdmission()
		admission.update("connection", 1)
		const controller = new AbortController()
		let cancelled = false
		const model: LanguageModelV4 = {
			specificationVersion: "v4",
			provider: "test",
			modelId: "test",
			supportedUrls: {},
			doGenerate: async () => {
				throw new Error("Not used")
			},
			doStream: async () => ({
				stream: new ReadableStream<LanguageModelV4StreamPart>({
					cancel() {
						cancelled = true
					},
				}),
			}),
		}
		await admittedTextModel(model, { admission, connectionId: "connection", signal: controller.signal }).doStream({
			prompt: [],
		})
		controller.abort()
		const release = await admission.acquire("connection", AbortSignal.timeout(2000))
		expect(cancelled).toBe(true)
		release()
	})
	it("releases slots when a provider rejects generation or fails while streaming", async () => {
		const admission = createAdmission()
		admission.update("connection", 1)
		const signal = AbortSignal.timeout(2000)
		const model: LanguageModelV4 = {
			specificationVersion: "v4",
			provider: "test",
			modelId: "test",
			supportedUrls: {},
			doGenerate: async () => {
				throw new Error("generation rejected")
			},
			doStream: async () => ({
				stream: new ReadableStream<LanguageModelV4StreamPart>({
					start(controller) {
						controller.error(new Error("stream failed"))
					},
				}),
			}),
		}
		const admitted = admittedTextModel(model, { admission, connectionId: "connection", signal })
		await expect(admitted.doGenerate({ prompt: [] })).rejects.toThrow("generation rejected")
		const result = await admitted.doStream({ prompt: [] })
		await expect(result.stream.getReader().read()).rejects.toThrow("stream failed")
		const release = await admission.acquire("connection", signal)
		release()
	})
	it("releases capacity during SDK retry backoff and cancels without another provider request", async () => {
		const admission = createAdmission()
		admission.update("connection", 1)
		const firstRequest = Promise.withResolvers<void>()
		const controller = new AbortController()
		const order: Array<string> = []
		const make = (name: string) =>
			createOpenAICompatible({
				name: "test",
				apiKey: "test",
				baseURL: "https://test.invalid",
				fetch: transport(async () => {
					order.push(name)
					if (name === "retrying") {
						firstRequest.resolve()
						return Response.json({ error: { message: "temporary" } }, { status: 429, headers: { "retry-after": "20" } })
					}
					return completion()
				}),
			})("model")
		const pending = generateText({
			model: admittedTextModel(make("retrying"), { admission, connectionId: "connection", signal: controller.signal }),
			prompt: "Hello",
			maxRetries: 2,
			abortSignal: controller.signal,
		})
		const failure = pending.catch((error: unknown) => error)
		await firstRequest.promise
		const signal = AbortSignal.timeout(2000)
		const result = await generateText({
			model: admittedTextModel(make("interactive"), { admission, connectionId: "connection", signal }),
			prompt: "Hello",
			maxRetries: 2,
			abortSignal: signal,
		})
		expect(result.text).toBe("OK")
		controller.abort()
		await failure
		expect(order).toEqual(["retrying", "interactive"])
	})
	it("lets the SDK retry twice and returns an exhausted failure", async () => {
		const admission = createAdmission()
		admission.update("connection", 1)
		let attempts = 0
		const model = createOpenAICompatible({
			name: "test",
			apiKey: "test",
			baseURL: "https://test.invalid",
			fetch: transport(async () => {
				attempts++
				return Response.json(
					{ error: { message: "quota exceeded" } },
					{ status: 429, headers: { "retry-after-ms": "1" } },
				)
			}),
		})("model")
		const signal = AbortSignal.timeout(2000)
		await expect(
			generateText({
				model: admittedTextModel(model, { admission, connectionId: "connection", signal }),
				prompt: "Hello",
				maxRetries: 2,
				abortSignal: signal,
			}),
		).rejects.toThrow()
		expect(attempts).toBe(3)
		const release = await admission.acquire("connection", signal)
		release()
	})
	it("holds a stream slot until cancellation, then cancels the provider and admits the next call", async () => {
		const admission = createAdmission()
		admission.update("connection", 1)
		let cancelled = false
		const model: LanguageModelV4 = {
			specificationVersion: "v4",
			provider: "test",
			modelId: "test",
			supportedUrls: {},
			doGenerate: async () => {
				throw new Error("Not used")
			},
			doStream: async () => ({
				stream: new ReadableStream<LanguageModelV4StreamPart>({
					cancel() {
						cancelled = true
					},
				}),
			}),
		}
		const signal = AbortSignal.timeout(2000)
		const stream = await admittedTextModel(model, { admission, connectionId: "connection", signal }).doStream({
			prompt: [],
		})
		let admitted = false
		const pending = admission.acquire("connection", signal).then((release) => {
			admitted = true
			return release
		})
		await Promise.resolve()
		expect(admitted).toBe(false)
		await stream.stream.cancel()
		const release = await pending
		expect(cancelled).toBe(true)
		release()
	})
})

const rejectionCases: Array<{ levels: Array<string>; message: string }> = [
	{
		message:
			"Unsupported value: 'reasoning_effort' does not support 'talqo-probe-effort' with this model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'.",
		levels: ["none", "low", "medium", "high", "xhigh"],
	},
	{
		message: "Invalid reasoning_effort: talqo-probe-effort. Valid values are: high, low, medium, none",
		levels: ["high", "low", "medium", "none"],
	},
	{
		message: "Unsupported parameter: 'reasoning_effort' is not supported with this model",
		levels: [],
	},
	{
		message:
			"litellm.UnsupportedParamsError: Invalid `reasoning_effort`: 'talqo-probe-effort'. Must be one of: 'minimal', 'low', 'medium', 'high', 'none', 'disable'.",
		levels: ["minimal", "low", "medium", "high", "none", "disable"],
	},
	{
		message: "Invalid reasoning_effort: 'talqo-probe-effort'. Must be one of: ['low', 'medium', 'high']",
		levels: ["low", "medium", "high"],
	},
]

describe("reasoning rejection parsing", () => {
	it.each(rejectionCases)("reads named levels from a rejection", ({ message, levels }) => {
		expect(reasoningLevelsFromError(rejection(400, message))).toEqual(levels)
	})

	it("ignores values named by a non-validation failure", () => {
		expect(reasoningLevelsFromError(rejection(500, "Valid values are: low, high"))).toEqual([])
	})

	it("ignores values named by an unrelated rejection", () => {
		expect(reasoningLevelsFromError(rejection(400, "Invalid model. Supported values are: mini, full"))).toEqual([])
	})

	it("reads levels when the parameter is named in structured data", () => {
		const error = new APICallError({
			message: "Supported values are: low, medium, high",
			statusCode: 400,
			url: "https://test.invalid",
			requestBodyValues: {},
			data: { error: { param: "reasoning_effort" } },
		})
		expect(reasoningLevelsFromError(error)).toEqual(["low", "medium", "high"])
	})
})

const probeInput = (baseURL: string) => ({
	providerId: "openai-compatible" as const,
	authMode: "static" as const,
	settings: { baseURL },
	credentials: { apiKey: "test-secret" },
	modelId: "model",
	signal: AbortSignal.timeout(2000),
})

describe("reasoning probe", () => {
	it("reads levels from a compatible provider rejection", async () => {
		let body: Record<string, unknown> = {}
		const provider = Bun.serve({
			port: 0,
			async fetch(request) {
				body = (await request.json()) as Record<string, unknown>
				return Response.json(
					{ error: { message: "Invalid reasoning_effort. Valid values are: low, medium, high" } },
					{ status: 400 },
				)
			},
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({
				support: "supported",
				levels: ["low", "medium", "high"],
			})
			expect(body.reasoning_effort).toBe("talqo-probe-effort")
			expect(body.max_tokens).toBe(64)
		} finally {
			await provider.stop(true)
		}
	})

	it("reads levels from a LiteLLM rejection", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json(
					{
						error: {
							message:
								"litellm.UnsupportedParamsError: Invalid `reasoning_effort`: 'talqo-probe-effort'. Must be one of: 'minimal', 'low', 'medium', 'high', 'none', 'disable'.",
						},
					},
					{ status: 400 },
				),
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({
				support: "supported",
				levels: ["minimal", "low", "medium", "high", "none", "disable"],
			})
		} finally {
			await provider.stop(true)
		}
	})

	it("reports unsupported when the provider rejects the parameter", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json(
					{ error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model" } },
					{ status: 400 },
				),
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({
				support: "unsupported",
				levels: [],
			})
		} finally {
			await provider.stop(true)
		}
	})

	it("reports unknown when a rejection only echoes the probe value", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json({ error: { message: "Unsupported parameter: 'talqo-probe-effort'" } }, { status: 400 }),
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({ support: "unknown", levels: [] })
		} finally {
			await provider.stop(true)
		}
	})

	it("reports unknown for an unrelated rejection", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json({ error: { message: "Invalid model. Supported values are: mini, full" } }, { status: 400 }),
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({ support: "unknown", levels: [] })
		} finally {
			await provider.stop(true)
		}
	})

	it("reports unknown when the provider accepts the probe", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json({
					id: "test",
					object: "chat.completion",
					created: 1,
					model: "model",
					choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 1, completion_tokens: 1 },
				}),
		})
		try {
			expect(await probeReasoning(probeInput(`${provider.url.origin}/v1`))).toEqual({ support: "unknown", levels: [] })
		} finally {
			await provider.stop(true)
		}
	})
})
