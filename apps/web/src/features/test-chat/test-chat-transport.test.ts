import { afterEach, describe, expect, test } from "bun:test"

import { createTestChatTransport } from "./test-chat-transport"

const AGENT_ID = "4d1f5e4e-6a8b-4c3e-9f0a-1b2c3d4e5f60"
const CONVERSATION_ID = "22222222-2222-4222-8222-222222222222"
const REQUEST_ID = "11111111-1111-4111-8111-111111111111"
const BASE = `/api/agents/${AGENT_ID}/test-chat`
const realWebSocket = globalThis.WebSocket

function requestUrl(input: RequestInfo | URL): string {
	if (typeof input === "string") return input
	return input instanceof URL ? input.href : input.url
}

afterEach(() => {
	globalThis.WebSocket = realWebSocket
})

describe("createTestChatTransport", () => {
	test("reads and cancels the chat on the agent's test-chat routes without a bearer token", async () => {
		const calls: Array<{ url: string; headers: Headers }> = []
		const responses = [
			new Response(JSON.stringify({ messages: [] }), { headers: { "Content-Type": "application/json" } }),
			new Response(null, { status: 204 }),
		]
		const transport = createTestChatTransport(AGENT_ID, async (input, init) => {
			calls.push({ url: requestUrl(input), headers: new Headers(init?.headers) })
			const response = responses.shift()
			if (!response) throw new Error("unexpected fetch")
			return response
		})
		const context = { apiUrl: "http://localhost", signal: new AbortController().signal, credential: CONVERSATION_ID }

		expect(await transport.loadConfiguration(context)).toMatchObject({ isAvailable: true })
		await transport.loadSession(context)
		await transport.cancelResponse(context)

		expect(calls.map((call) => call.url)).toEqual([
			`http://localhost${BASE}/conversations/${CONVERSATION_ID}`,
			`http://localhost${BASE}/conversations/${CONVERSATION_ID}/cancel`,
		])
		expect(calls.some((call) => call.headers.has("Authorization"))).toBe(false)
	})

	test("opens the chat socket on the agent's test-chat route", async () => {
		const opened: Array<string> = []
		globalThis.WebSocket = class extends EventTarget {
			constructor(url: string | URL) {
				super()
				opened.push(String(url))
				throw new Error("captured")
			}
		} as unknown as typeof WebSocket
		const transport = createTestChatTransport(AGENT_ID)

		await expect(
			transport.sendMessage({
				apiUrl: "https://dashboard.example.com",
				signal: new AbortController().signal,
				credential: CONVERSATION_ID,
				requestId: REQUEST_ID,
				text: "hi",
			}),
		).rejects.toThrow("captured")
		expect(opened).toEqual([`wss://dashboard.example.com${BASE}/socket`])
	})
})
