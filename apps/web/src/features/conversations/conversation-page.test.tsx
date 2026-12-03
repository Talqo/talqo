import type { QueryClient } from "@/testing/component-harness"

import { json } from "@/testing/api-responses"
import { act, createTestHarness, type Root, settle } from "@/testing/component-harness"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { renderConversationsPage } from "./-render-with-providers"

const { ConversationPage } = await import("./conversation-page")
const { createMemoryHistory, createRootRoute, createRouter } = await import("@tanstack/react-router")
const { t } = await import("i18next")

const AGENT = { id: "11111111-1111-4111-8111-111111111111", name: "Shop helper" }
const CONVERSATION_ID = "77777777-0000-4000-8000-000000000001"
const TRANSCRIPT_URL = `/api/conversations/${CONVERSATION_ID}`
const PROBLEM_TYPE = "https://docs.talqo.chat/problems#"

let transcript: () => Promise<Response>
let host: HTMLDivElement
let root: Root
let queryClient: InstanceType<typeof QueryClient>
let harness: ReturnType<typeof createTestHarness>

function problem(code: string, status: number): Response {
	return json({ code, type: `${PROBLEM_TYPE}${code}` }, status)
}

const conversationWith = (text: string) => ({
	id: CONVERSATION_ID,
	agentId: AGENT.id,
	startedAt: "2026-10-01T10:00:00.000Z",
	messages: [
		{
			id: "1",
			role: "user",
			text,
			parts: [{ type: "text", text }],
			outcome: "completed",
			createdAt: "2026-10-01T10:00:00.000Z",
		},
	],
})

const found = () => json({ conversation: conversationWith("Where is my order?") })

async function renderPage() {
	const rootRoute = createRootRoute({
		component: () => <ConversationPage conversationId={CONVERSATION_ID} listSearch={{ page: 2 }} />,
	})
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
	await renderConversationsPage(root, queryClient, router)
	await settle()
}

function alertText(): string | null | undefined {
	return host.querySelector("[role=alert] p")?.textContent
}

beforeEach(() => {
	harness = createTestHarness({
		fetch: (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
			if (url === "/api/agents") return json({ agents: [AGENT] })
			if (url === TRANSCRIPT_URL) return transcript()
			throw new Error(`unexpected request ${url}`)
		}) as typeof fetch,
	})
	;({ host, root, queryClient } = harness)
})

afterEach(async () => {
	await harness.dispose()
})

describe("ConversationPage", () => {
	test("announces loading, then shows the transcript with its agent", async () => {
		const pending = Promise.withResolvers<Response>()
		transcript = () => pending.promise

		await renderPage()
		expect(host.querySelector("output")?.textContent).toBe(t("conversations.loadingTranscript"))

		await act(async () => pending.resolve(found()))
		await settle()

		expect(host.querySelector("h1")?.textContent).toBe("Where is my order?")
		expect(host.textContent).toContain("Where is my order?")
		expect(host.textContent).toContain(AGENT.name)
	})

	test("falls back to the agent when the first message is blank", async () => {
		transcript = async () => json({ conversation: conversationWith("   ") })

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe(AGENT.name)
	})

	test("bounds a long first message in the heading", async () => {
		transcript = async () => json({ conversation: conversationWith("a".repeat(200)) })

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe(`${"a".repeat(80)}…`)
	})

	test("keeps a first message of exactly the preview limit intact", async () => {
		transcript = async () => json({ conversation: conversationWith("a".repeat(80)) })

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe("a".repeat(80))
	})

	test("offers a retry when the transcript request fails without a problem body", async () => {
		transcript = async () => {
			throw new Error("offline")
		}

		await renderPage()

		expect(host.querySelector("[role=alert] p")?.textContent).toBe(t("auth.errorFallback"))
		expect(host.textContent).toContain(t("common.retry"))
	})

	test("names the unknown agent when the conversation has no visitor message", async () => {
		transcript = async () =>
			json({
				conversation: {
					id: CONVERSATION_ID,
					agentId: "removed-agent",
					startedAt: "2026-10-01T10:00:00.000Z",
					messages: [],
				},
			})

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe(t("conversations.unknownAgent"))
		expect(host.textContent).toContain(t("conversations.unknownAgent"))
	})

	test("uses the first visitor message even when the agent replied first", async () => {
		transcript = async () =>
			json({
				conversation: {
					id: CONVERSATION_ID,
					agentId: AGENT.id,
					startedAt: "2026-10-01T10:00:00.000Z",
					messages: [
						{
							id: "1",
							role: "assistant",
							text: "Welcome",
							parts: [{ type: "text", text: "Welcome" }],
							outcome: "completed",
							createdAt: "2026-10-01T10:00:00.000Z",
						},
						{
							id: "2",
							role: "user",
							text: "Where is my order?",
							parts: [{ type: "text", text: "Where is my order?" }],
							outcome: "completed",
							createdAt: "2026-10-01T10:00:00.000Z",
						},
					],
				},
			})

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe("Where is my order?")
	})

	test("uses the visitor question instead of site context in the heading", async () => {
		const question = "Where is my order?"
		const text = `Site context:\nCurrent page path: /${"orders/".repeat(20)}\n\n---\n${question}`
		transcript = async () => json({ conversation: conversationWith(text) })

		await renderPage()

		expect(host.querySelector("h1")?.textContent).toBe(question)
		expect(host.textContent).toContain(text)
	})

	test("returns to the list page the operator came from", async () => {
		transcript = async () => found()

		await renderPage()

		const back = [...host.querySelectorAll("a")].find(
			(link) => link.textContent === t("conversations.backToConversations"),
		)
		expect(back?.getAttribute("href")).toBe("/dashboard/conversations?page=2")
	})

	test("says a missing conversation no longer exists, without a pointless retry", async () => {
		transcript = async () => problem("conversation-not-found", 404)

		await renderPage()

		expect(alertText()).toBe(t("problems.conversation-not-found"))
		expect(host.textContent).not.toContain(t("common.retry"))
	})

	test("offers a retry when loading fails", async () => {
		let attempts = 0
		transcript = async () => {
			attempts += 1
			return attempts === 1 ? problem("internal-server-error", 500) : found()
		}

		await renderPage()
		expect(alertText()).toBe(t("problems.internal-server-error"))

		const retry = [...host.querySelectorAll("button")].find((element) => element.textContent === t("common.retry"))
		await act(async () => retry?.click())
		await settle()

		expect(alertText()).toBeUndefined()
		expect(host.textContent).toContain("Where is my order?")
	})
})
