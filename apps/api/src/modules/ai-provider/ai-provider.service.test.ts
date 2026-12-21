import { HTTP_STATUS } from "@/http/status.ts"
import { createCredentialVault } from "@/lib/credential-vault.ts"
import { tool } from "ai"
import { afterAll, describe, expect, it, mock, spyOn } from "bun:test"
import { z } from "zod"

import type { ModelDraft } from "./ai-provider.contract.ts"
import type { ToolEvent } from "./ai-provider.service.ts"
import type { StoredConfiguration, StoredConnection } from "./ai-provider.types.ts"
import type { UsageRecorder } from "./ai-provider.usage.ts"

import { ModelDiscoveryError } from "./ai-provider.discovery.ts"
import { createAiProviderService, ProviderContextLimitError } from "./ai-provider.service.ts"

const vault = createCredentialVault(Buffer.alloc(32, 1).toString("base64url"), "talqo:ai-provider-credentials:v1")

function memoryService(
	usage: UsageRecorder = { startUsage: async () => crypto.randomUUID(), finishUsage: async () => {} },
	failFind = false,
) {
	let configuration: StoredConfiguration = { revision: 0, text: null, embedding: null, smallText: null }
	const connections = new Map<string, StoredConnection>()
	const service = createAiProviderService({
		vault,
		usage,
		discover: async () => ["discovered-model"],
		repository: {
			find: async () => {
				if (failFind) throw new Error("Database unavailable")
				return structuredClone(configuration)
			},
			listConnections: async () => [...connections.values()],
			findConnection: async (id) => connections.get(id),
			createConnection: async (connection) => {
				connections.set(connection.id, connection)
				return connection
			},
			upsertConnection: async (connection) => {
				const saved = { ...connection, revision: (connections.get(connection.id)?.revision ?? 0) + 1 }
				connections.set(saved.id, saved)
				return saved
			},
			updateConnection: async (connection, revision) => {
				if (connections.get(connection.id)?.revision !== revision) return undefined
				const saved = { ...connection, revision: revision + 1 }
				connections.set(saved.id, saved)
				return saved
			},
			removeConnection: async (id, revision) => {
				const references = (["text", "embedding", "smallText"] as const).filter(
					(role) => configuration[role]?.connectionId === id,
				)
				if (references.length) return { references }
				if (connections.get(id)?.revision !== revision) return { deleted: false }
				return { deleted: connections.delete(id) }
			},
			save: async (next, revision) => {
				if (configuration.revision !== revision) return undefined
				configuration = { ...next, revision: revision + 1 }
				return structuredClone(configuration)
			},
		},
	})
	return { service, connections }
}

const requests: Array<Record<string, unknown>> = []
let failures = 0
let inFlight = 0
let peakInFlight = 0
const server = Bun.serve({
	port: 0,
	async fetch(request) {
		inFlight += 1
		peakInFlight = Math.max(peakInFlight, inFlight)
		try {
			await Bun.sleep(5)
			const body = (await request.json()) as Record<string, unknown>
			requests.push(body)
			if (failures-- > 0)
				return Response.json({ error: { message: "temporary" } }, { status: 429, headers: { "retry-after-ms": "1" } })
			if (request.url.endsWith("/embeddings"))
				return Response.json({
					data: [{ embedding: [0.1, 0.2], index: 0 }],
					usage: { prompt_tokens: 2, total_tokens: 2 },
				})
			return Response.json({
				id: "test",
				object: "chat.completion",
				created: 1,
				model: "test-model",
				choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
			})
		} finally {
			inFlight -= 1
		}
	},
})
afterAll(() => server.stop(true))

const connectionInput = {
	name: "Primary",
	providerId: "openai-compatible" as const,
	authMode: "static" as const,
	settings: { baseURL: `${server.url.origin}/v1` },
	credentials: { apiKey: "test-secret" },
	concurrencyLimit: 10,
}
const chunk = (value: unknown, reason: string | null) =>
	`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text", choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`
function draft(id: string): ModelDraft {
	return {
		text: { connectionId: id, modelId: "text", reasoningEffort: null },
		embedding: { connectionId: id, modelId: "embed", reasoningEffort: null },
		smallText: null,
	}
}

async function textOperationAt(baseURL: string) {
	const { service } = memoryService()
	const connection = await service.createConnection({ ...connectionInput, settings: { baseURL } })
	await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
	return service.prepareTextOperation({
		messages: [{ role: "user", content: "Hello" }],
		maxOutputTokens: 20,
		sessionId: "conversation-id",
		timeoutMs: 2000,
	})
}

function toolServer(options: { embeddings?: boolean; failSecond?: boolean } = {}) {
	let generationCalls = 0
	const provider = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = (await request.json()) as { messages?: Array<{ role: string }> }
			if (options.embeddings && request.url.endsWith("/embeddings"))
				return Response.json({ data: [{ embedding: [1, 2], index: 0 }] })
			generationCalls++
			if (options.failSecond && generationCalls === 2)
				return Response.json({ error: { message: "temporary" } }, { status: 429, headers: { "retry-after-ms": "1" } })
			const afterTool = body.messages?.some(({ role }) => role === "tool")
			const delta = afterTool
				? { content: "Done" }
				: {
						tool_calls: [{ index: 0, id: "call-one", type: "function", function: { name: "lookup", arguments: "{}" } }],
					}
			return new Response(chunk(delta, null) + chunk({}, afterTool ? "stop" : "tool_calls") + "data: [DONE]\n\n", {
				headers: { "content-type": "text/event-stream" },
			})
		},
	})
	return { generationCalls: () => generationCalls, provider }
}

async function toolOperation(
	service: ReturnType<typeof memoryService>["service"],
	baseURL: string,
	concurrencyLimit = connectionInput.concurrencyLimit,
) {
	const connection = await service.createConnection({ ...connectionInput, settings: { baseURL }, concurrencyLimit })
	await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
	return service.prepareTextOperation({
		messages: [{ role: "user", content: "Look up" }],
		maxOutputTokens: 50,
		sessionId: "conversation-id",
		timeoutMs: 2000,
	})
}

describe("AI provider service", () => {
	it("captures every embedding request, including retry attempts, with caller attribution", async () => {
		const startUsage = mock(async () => crypto.randomUUID())
		const finishUsage = mock(async () => {})
		const { service } = memoryService({ startUsage, finishUsage })
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const operation = await service.prepareEmbeddingOperation()
		const attribution = { purpose: "knowledge-base" as const, agentId: "shop", stage: "ingestion" as const }
		const before = requests.length
		failures = 1
		await operation.embed("Customer need", attribution)
		const attempts = requests.length - before
		expect(attempts).toBeGreaterThan(1)
		expect(startUsage.mock.calls.length).toBe(attempts)
		expect(startUsage).toHaveBeenLastCalledWith({ ...attribution, provider: "openai-compatible", model: "embed" })
		expect(finishUsage.mock.calls.length).toBe(attempts)
		expect(finishUsage).toHaveBeenLastCalledWith(expect.any(String), {
			outcome: "completed",
			result: { inputText: "Customer need", outputText: "", usage: { inputTokens: 2, outputTokens: 0 } },
		})
	})

	it("does not make a paid request when usage start fails", async () => {
		const finishUsage = mock(async () => {})
		const { service } = memoryService({
			startUsage: async () => {
				throw new Error("Usage database unavailable")
			},
			finishUsage,
		})
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const operation = await service.prepareEmbeddingOperation()
		const before = requests.length
		await expect(operation.embed("Customer need", { purpose: "configuration" })).rejects.toMatchObject({
			retryable: false,
		})
		expect(requests.length - before).toBe(0)
		expect(finishUsage).not.toHaveBeenCalled()
	})

	it("keeps the paid result when usage finish fails after retries", async () => {
		const finishUsage = mock(async () => {
			throw new Error("Usage database unavailable")
		})
		const consoleError = spyOn(console, "error").mockImplementation(() => undefined)
		try {
			const { service } = memoryService({
				startUsage: async () => crypto.randomUUID(),
				finishUsage,
			})
			const connection = await service.createConnection(connectionInput)
			await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
			const operation = await service.prepareEmbeddingOperation()
			const before = requests.length
			expect(await operation.embed("Customer need", { purpose: "configuration" })).toEqual([0.1, 0.2])
			expect(requests.length - before).toBe(1)
			expect(finishUsage.mock.calls.length).toBeGreaterThan(1)
			expect(consoleError).toHaveBeenCalledWith(
				"ai-provider.usage.failed",
				expect.objectContaining({
					purpose: "configuration",
					provider: "openai-compatible",
					errorType: "Error",
				}),
			)
		} finally {
			consoleError.mockRestore()
		}
	})

	it("does not turn transient configuration reads into unusable configuration", async () => {
		const { service } = memoryService(undefined, true)
		await expect(service.prepareEmbeddingOperation()).rejects.toThrow("Database unavailable")
		await expect(service.prepareBackgroundTextOperation({ role: "text", timeoutMs: 2000 })).rejects.toThrow(
			"Database unavailable",
		)
		await expect(
			service.prepareTextOperation({
				messages: [{ role: "user", content: "Hello" }],
				maxOutputTokens: 20,
				sessionId: "session",
				timeoutMs: 2000,
			}),
		).rejects.toThrow("Database unavailable")
	})

	it("inherits the complete text selection for background small-text generation without tools", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({
			...draft(connection.id),
			text: { connectionId: connection.id, modelId: "inherited", reasoningEffort: "high" },
			expectedRevision: 0,
		})
		const operation = await service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })
		const text = await service.prepareBackgroundTextOperation({ role: "text", timeoutMs: 2000 })
		expect(operation.key).toBe(text.key)
		const result = await operation.generate(
			{
				messages: [
					{ role: "system", content: "Extract needs." },
					{ role: "user", content: "How much?" },
				],
				maxOutputTokens: 50,
			},
			{ purpose: "configuration" },
		)
		expect(result).toMatchObject({
			text: "OK",
			provider: "openai-compatible",
			model: "inherited",
			usage: { inputTokens: 1, outputTokens: 1 },
		})
		expect(requests.at(-1)).toMatchObject({ model: "inherited", reasoning_effort: "high" })
		expect(requests.at(-1)).not.toHaveProperty("tools")
		expect(operation.key).toMatch(/^[a-f0-9]{64}$/)
	})
	it("pins the small-text override and never falls back when that override becomes unusable", async () => {
		const { service, connections } = memoryService()
		const primary = await service.createConnection(connectionInput)
		const small = await service.createConnection({ ...connectionInput, name: "Small" })
		await service.saveConfiguration({
			...draft(primary.id),
			smallText: { connectionId: small.id, modelId: "small", reasoningEffort: "low" },
			expectedRevision: 0,
		})
		const operation = await service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })
		await operation.generate(
			{ messages: [{ role: "user", content: "Extract" }], maxOutputTokens: 50 },
			{ purpose: "configuration" },
		)
		expect(requests.at(-1)).toMatchObject({ model: "small", reasoning_effort: "low" })
		const stored = connections.get(small.id)
		if (!stored) throw new Error("Missing test connection")
		connections.set(small.id, { ...stored, credentials: null })
		await expect(service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })).rejects.toThrow(
			"configuration is unusable",
		)
		expect((await service.prepareBackgroundTextOperation({ role: "text", timeoutMs: 2000 })).model).toBe("text")
	})
	it("keeps effective identity through scheduling edits but changes it for model and reasoning changes", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const original = await service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })
		const { credentials: _credentials, ...withoutCredentials } = connectionInput
		await service.updateConnection(connection.id, {
			...withoutCredentials,
			name: "Renamed",
			concurrencyLimit: 2,
			expectedRevision: 1,
		})
		expect((await service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })).key).toBe(
			original.key,
		)
		await service.saveConfiguration({
			...draft(connection.id),
			text: { connectionId: connection.id, modelId: "replacement", reasoningEffort: "low" },
			expectedRevision: 1,
		})
		const replacement = await service.prepareBackgroundTextOperation({ role: "smallText", timeoutMs: 2000 })
		expect(replacement.key).not.toBe(original.key)
		await original.generate(
			{ messages: [{ role: "user", content: "Pinned" }], maxOutputTokens: 20 },
			{ purpose: "configuration" },
		)
		expect(requests.at(-1)).toMatchObject({ model: "text" })
	})
	it("returns embedding usage and attribution without changing vector-only callers", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const operation = await service.prepareEmbeddingOperation({ background: true })
		expect(await operation.embed("Customer need", { purpose: "configuration" })).toEqual([0.1, 0.2])
		expect(await operation.embed("Existing caller", { purpose: "configuration" })).toEqual([0.1, 0.2])
		expect(operation.identity).toMatch(/^[a-f0-9]{64}$/)
	})
	it("does not replay a provider stream after partial output fails", async () => {
		const fail = Promise.withResolvers<void>()
		let calls = 0
		const provider = Bun.serve({
			port: 0,
			fetch: () => {
				calls++
				return new Response(
					new ReadableStream<Uint8Array>({
						async start(controller) {
							controller.enqueue(new TextEncoder().encode(chunk({ content: "Partial" }, null)))
							await fail.promise
							controller.error(new Error("provider stream dropped"))
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				)
			},
		})
		try {
			const operation = await textOperationAt(`${provider.url.origin}/v1`)
			const output: Array<string> = []
			const collect = async () => {
				for await (const event of operation.invoke(new AbortController().signal, { purpose: "configuration" })) {
					if (event.type === "text") {
						output.push(event.text)
						fail.resolve()
					}
				}
			}
			await expect(collect()).rejects.toThrow("Text generation failed")
			expect(output.join("")).toBe("Partial")
			expect(calls).toBe(1)
		} finally {
			fail.resolve()
			await provider.stop(true)
		}
	})
	it("pins inference identity and endpoint across later connection edits", async () => {
		const { service } = memoryService()
		const replacement = Bun.serve({ port: 0, fetch: () => Response.json({ data: [{ embedding: [9, 8], index: 0 }] }) })
		try {
			const connection = await service.createConnection(connectionInput)
			await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
			const pinned = await service.prepareEmbeddingOperation()
			await service.updateConnection(connection.id, {
				...connectionInput,
				expectedRevision: 1,
				settings: { baseURL: `${replacement.url.origin}/v1` },
			})
			const current = await service.prepareEmbeddingOperation()
			expect(current.key).not.toBe(pinned.key)
			expect(await pinned.embed("old", { purpose: "configuration" })).toEqual([0.1, 0.2])
			expect(await current.embed("new", { purpose: "configuration" })).toEqual([9, 8])
		} finally {
			await replacement.stop(true)
		}
	})
	it("classifies a context-limit rejection without exposing provider text", async () => {
		const provider = Bun.serve({
			port: 0,
			fetch: () =>
				Response.json({ error: { message: "secret response: maximum context length exceeded" } }, { status: 400 }),
		})
		try {
			const operation = await textOperationAt(`${provider.url.origin}/v1`)
			let caught: unknown
			try {
				await Array.fromAsync(operation.invoke(new AbortController().signal, { purpose: "configuration" }))
			} catch (error) {
				caught = error
			}
			expect(caught).toBeInstanceOf(ProviderContextLimitError)
			expect(String(caught)).not.toContain("secret response")
		} finally {
			await provider.stop(true)
		}
	})
	it("releases capacity before tools and retries only the later model call", async () => {
		const startUsage = mock(async () => crypto.randomUUID())
		const finishUsage = mock(async () => {})
		const { service } = memoryService({ startUsage, finishUsage })
		let toolExecutions = 0
		const { generationCalls, provider } = toolServer({ embeddings: true, failSecond: true })
		try {
			const operation = await toolOperation(service, `${provider.url.origin}/v1`, 1)
			const embedding = await service.prepareEmbeddingOperation({ timeoutMs: 2000 })
			const events: Array<ToolEvent> = []
			const output: Array<string> = []
			const order: Array<string> = []
			for await (const event of operation.invoke(
				new AbortController().signal,
				{ purpose: "configuration" },
				{
					names: new Map([["lookup", { serverName: "Shop", toolName: "lookup" }]]),
					tools: {
						lookup: tool({
							inputSchema: z.object({}),
							execute: async () => {
								toolExecutions++
								order.push("execute")
								return embedding.embed("retrieval", { purpose: "configuration" })
							},
						}),
					},
				},
				(toolEvent) => {
					order.push(toolEvent.type)
					events.push(toolEvent)
				},
			)) {
				if (event.type === "text") {
					output.push(event.text)
					order.push("text")
				} else if (event.type === "step-start") order.push("step-start")
			}
			expect(output.join("")).toBe("Done")
			expect(toolExecutions).toBe(1)
			const providerCalls = generationCalls()
			expect(providerCalls).toBeGreaterThan(2)
			expect(startUsage.mock.calls.length).toBe(providerCalls + 1)
			expect(finishUsage.mock.calls.length).toBe(providerCalls + 1)
			expect(order).toEqual(["step-start", "tool-start", "execute", "tool-end", "step-start", "text"])
			expect(events).toEqual([
				{
					type: "tool-start",
					identity: { serverName: "Shop", toolName: "lookup" },
					toolCallId: "call-one",
					toolName: "lookup",
					input: {},
				},
				{
					type: "tool-end",
					identity: { serverName: "Shop", toolName: "lookup" },
					toolCallId: "call-one",
					outcome: "completed",
					output: [1, 2],
				},
			])
		} finally {
			await provider.stop(true)
		}
	})
	it("reports one failed end when the tool execution throws", async () => {
		const { service } = memoryService()
		const { provider } = toolServer()
		try {
			const operation = await toolOperation(service, `${provider.url.origin}/v1`)
			const events: Array<ToolEvent> = []
			await Array.fromAsync(
				operation.invoke(
					new AbortController().signal,
					{ purpose: "configuration" },
					{
						names: new Map([["lookup", { serverName: "Shop", toolName: "lookup" }]]),
						tools: {
							lookup: tool({
								inputSchema: z.object({}),
								execute: async (): Promise<unknown> => {
									throw new Error("boom")
								},
							}),
						},
					},
					(toolEvent) => {
						events.push(toolEvent)
					},
				),
			)
			expect(events).toEqual([
				{
					type: "tool-start",
					identity: { serverName: "Shop", toolName: "lookup" },
					toolCallId: "call-one",
					toolName: "lookup",
					input: {},
				},
				{
					type: "tool-end",
					identity: { serverName: "Shop", toolName: "lookup" },
					toolCallId: "call-one",
					outcome: "failed",
					errorText: "Tool execution failed",
				},
			])
		} finally {
			await provider.stop(true)
		}
	})
	it("stops the tool loop at 64 steps only after the page tool runs", async () => {
		for (const { limit, toolName } of [
			{ limit: 64, toolName: "talqo_page" },
			{ limit: 5, toolName: "lookup" },
		]) {
			let calls = 0
			const provider = Bun.serve({
				port: 0,
				async fetch(request) {
					await request.json()
					calls++
					const toolCalls = [
						{ index: 0, id: `call-${calls}`, type: "function", function: { name: toolName, arguments: "{}" } },
					]
					return new Response(chunk({ tool_calls: toolCalls }, "tool_calls") + "data: [DONE]\n\n", {
						headers: { "content-type": "text/event-stream" },
					})
				},
			})
			try {
				const { service } = memoryService()
				const connection = await service.createConnection({
					...connectionInput,
					settings: { baseURL: `${provider.url.origin}/v1` },
				})
				await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
				const operation = await service.prepareTextOperation({
					messages: [{ role: "user", content: "Go" }],
					maxOutputTokens: 10,
					sessionId: "conversation-id",
					timeoutMs: 30_000,
				})
				await Array.fromAsync(
					operation.invoke(
						new AbortController().signal,
						{ purpose: "configuration" },
						{
							names: new Map([[toolName, { source: "client", serverName: "", toolName }]]),
							tools: { [toolName]: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true }) }) },
						},
					),
				)
				expect(calls).toBe(limit)
			} finally {
				await provider.stop(true)
			}
		}
	})
	it("saves connections independently, redacts secrets, and protects independent revisions", async () => {
		const { service, connections } = memoryService()
		const first = await service.createConnection(connectionInput)
		const second = await service.createConnection({ ...connectionInput, name: "Second" })
		expect(first.id).not.toBe(second.id)
		expect(JSON.stringify(await service.listConnections())).not.toContain("test-secret")
		const stored = connections.get(first.id)
		expect(JSON.stringify(stored)).not.toContain("test-secret")
		expect(await service.getConfiguration()).toMatchObject({ revision: 0, health: "unconfigured" })
		await service.saveConfiguration({ ...draft(first.id), expectedRevision: 0 })
		await service.updateConnection(second.id, { ...connectionInput, name: "Renamed", expectedRevision: 1 })
		expect((await service.getConfiguration()).revision).toBe(1)
		await expect(service.saveConfiguration({ ...draft(first.id), expectedRevision: 0 })).rejects.toThrow("changed")
		await expect(service.updateConnection(second.id, { ...connectionInput, expectedRevision: 1 })).rejects.toThrow(
			"changed",
		)
	})

	it("annotates the first embedding selection as changed", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const annotations: Array<unknown> = []
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 }, (fields) =>
			annotations.push(fields),
		)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 1 }, (fields) =>
			annotations.push(fields),
		)
		expect(annotations).toEqual([{ "ai.embedding.changed": true }, { "ai.embedding.changed": false }])
	})

	it("preserves secrets on rename but requires replacement after authentication context changes", async () => {
		const { service, connections } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const envelope = connections.get(connection.id)?.credentials
		const { credentials: _secret, ...input } = connectionInput
		await service.updateConnection(connection.id, { ...input, name: "Renamed", expectedRevision: 1 })
		expect(connections.get(connection.id)?.credentials).toEqual(envelope)
		await expect(
			service.updateConnection(connection.id, {
				...input,
				settings: { baseURL: "https://other.test" },
				expectedRevision: 2,
			}),
		).rejects.toThrow("Credentials")
	})

	it("keeps stable embedding identity across non-context edits", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const operation = await service.prepareEmbeddingOperation()
		expect(operation.key).toBe(JSON.stringify(["openai-compatible", "embed", [["baseURL", `${server.url.origin}/v1`]]]))
		expect(await operation.embed("hello", { purpose: "configuration" })).toEqual([0.1, 0.2])
		await service.updateConnection(connection.id, {
			...connectionInput,
			name: "New name",
			concurrencyLimit: 1,
			expectedRevision: 1,
		})
		expect((await service.prepareEmbeddingOperation()).key).toBe(operation.key)
	})

	it("checks readiness only for text, rejects referenced removal, and hard deletes unused credentials", async () => {
		const { service, connections } = memoryService()
		const connection = await service.createConnection(connectionInput)
		await service.saveConfiguration({ ...draft(connection.id), expectedRevision: 0 })
		const unused = await service.createConnection({ ...connectionInput, name: "Unused" })
		const broken = connections.get(unused.id)
		if (!broken?.credentials) throw new Error("Missing fixture")
		broken.credentials.ciphertext = "invalid"
		expect(await service.canGenerateText()).toBe(true)
		await expect(service.removeConnection(connection.id, 1)).rejects.toThrow("text, embedding")
		await service.removeConnection(unused.id, 1)
		expect(connections.has(unused.id)).toBe(false)
	})

	it("tests draft effort without saves, retries a 429, and does not duplicate inherited small text", async () => {
		requests.length = 0
		failures = 1
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const input = draft(connection.id)
		input.text.reasoningEffort = "custom-effort"
		const result = await service.testConfiguration(input)
		expect(result.results).toEqual([
			{ role: "text", outcome: "success" },
			{ role: "embedding", outcome: "success" },
		])
		expect(requests.filter((request) => request.reasoning_effort === "custom-effort").length).toBeGreaterThanOrEqual(1)
		expect(requests).toHaveLength(3)
		expect((await service.getConfiguration()).revision).toBe(0)
	})

	it("tests every role in sequence so one provider burst cannot reject the rest", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const input = draft(connection.id)
		input.smallText = { ...input.text, modelId: "small" }
		inFlight = 0
		peakInFlight = 0
		const result = await service.testConfiguration(input)
		expect(result.results).toEqual([
			{ role: "text", outcome: "success" },
			{ role: "embedding", outcome: "success" },
			{ role: "smallText", outcome: "success" },
		])
		expect(peakInFlight).toBe(1)
	})

	it("shares one timeout across draft probes and skips calls after it expires", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const input = draft(connection.id)
		input.smallText = { ...input.text, modelId: "small" }
		requests.length = 0
		const timeout = AbortSignal.timeout
		let calls = 0
		AbortSignal.timeout = () => {
			calls++
			return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"))
		}
		try {
			const result = await service.testConfiguration(input)
			expect(result.results).toEqual([
				{ role: "text", outcome: "timeout" },
				{ role: "embedding", outcome: "timeout" },
				{ role: "smallText", outcome: "timeout" },
			])
			expect(calls).toBe(1)
			expect(requests).toHaveLength(0)
		} finally {
			AbortSignal.timeout = timeout
		}
	})

	it("skips draft probes when the caller has already cancelled", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const input = draft(connection.id)
		input.smallText = { ...input.text, modelId: "small" }
		requests.length = 0
		const result = await service.testConfiguration(input, AbortSignal.abort())
		expect(result.results).toEqual([
			{ role: "text", outcome: "cancelled" },
			{ role: "embedding", outcome: "cancelled" },
			{ role: "smallText", outcome: "cancelled" },
		])
		expect(requests).toHaveLength(0)
	})

	it("tests an explicit small model and reports safe failures without returning provider data", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const anthropic = await service.createConnection({ ...connectionInput, providerId: "anthropic", settings: {} })
		const input = draft(connection.id)
		input.smallText = { connectionId: anthropic.id, modelId: "claude-opus-4-6", reasoningEffort: "not-supported" }
		const result = await service.testConfiguration(input)
		expect(result.results).toContainEqual({ role: "smallText", outcome: "rejected" })
		expect(JSON.stringify(result)).not.toContain("test-secret")
	})
	it("maps an expired discovery admission wait to a bounded discovery error", async () => {
		const { service } = memoryService()
		const connection = await service.createConnection(connectionInput)
		const timeout = AbortSignal.timeout
		AbortSignal.timeout = () => AbortSignal.abort(new DOMException("Timed out", "TimeoutError"))
		try {
			const error = (await service
				.discoverModels({ connectionId: connection.id })
				.catch((cause: unknown) => cause)) as ModelDiscoveryError
			expect(error).toBeInstanceOf(ModelDiscoveryError)
			expect(error.code).toBe("unreachable")
			expect(error.status).toBe(HTTP_STATUS.BAD_GATEWAY)
		} finally {
			AbortSignal.timeout = timeout
		}
	})
})
