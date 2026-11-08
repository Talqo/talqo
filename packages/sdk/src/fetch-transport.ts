import type {
	CancelChatGenerationBody,
	ChatEventV1,
	GetChatSession200,
	GetChatSession200MessagesItem,
	GetChatSession200MessagesItemOutcome as MessageOutcome,
	SendChatMessageBody,
} from "./generated/contracts.ts"
import type { ChatError, ChatEvent, ChatTransport } from "./types.ts"

import { GetChatSession200MessagesItemOutcome, GetChatSession200MessagesItemRole } from "./generated/contracts.ts"
import { parseSseStream } from "./sse.ts"
import { isChatErrorCode } from "./types.ts"

type FetchImplementation = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type FetchChatTransportOptions = {
	fetch?: FetchImplementation
	getPagePath?: () => string | undefined
	now?: () => Date
}

export class ChatTransportError extends Error {
	readonly detail: ChatError

	constructor(detail: ChatError) {
		super(detail.code)
		this.name = "ChatTransportError"
		this.detail = detail
	}
}

const MILLISECONDS_PER_SECOND = 1000
const HTTP_OK = 200
const JSON_HEADERS = { Accept: "application/json" } as const
const JSON_POST_HEADERS = { Accept: "application/json", "Content-Type": "application/json" } as const
const SSE_POST_HEADERS = { Accept: "text/event-stream", "Content-Type": "application/json" } as const
const MESSAGE_ROLES = Object.values(GetChatSession200MessagesItemRole)
const MESSAGE_OUTCOMES = Object.values(GetChatSession200MessagesItemOutcome)
const TOOL_OUTCOMES = ["completed", "failed", "cancelled"] as const
const TERMINAL_OUTCOMES = MESSAGE_OUTCOMES.filter(
	(outcome): outcome is Exclude<MessageOutcome, "streaming"> => outcome !== "streaming",
)
const ERROR_OUTCOMES = TERMINAL_OUTCOMES.filter(
	(outcome): outcome is Exclude<MessageOutcome, "streaming" | "completed"> => outcome !== "completed",
)

function endpoint(apiUrl: string, path: string): string {
	const url = new URL(apiUrl)
	url.pathname = path
	url.search = ""
	url.hash = ""
	return url.toString()
}

async function* responseChunks(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
	const reader = body.getReader()
	const abort = () => void reader.cancel(signal.reason)
	if (signal.aborted) {
		await reader.cancel(signal.reason)
		throw signal.reason
	}
	signal.addEventListener("abort", abort, { once: true })
	let consumed = false
	try {
		while (true) {
			const result = await reader.read()
			signal.throwIfAborted()
			if (result.done) {
				consumed = true
				return
			}
			yield result.value
		}
	} finally {
		signal.removeEventListener("abort", abort)
		// An abandoned stream must cancel its body, not just release the lock onto an open connection.
		if (!consumed) await reader.cancel().catch(() => undefined)
		reader.releaseLock()
	}
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
	try {
		return (await response.json()) as unknown
	} catch {
		if (signal.aborted) throw signal.reason
		throw invalidResponse(response.status)
	}
}

function invalidResponse(status: number): ChatTransportError {
	return new ChatTransportError({
		code: "invalid-response",
		status,
	})
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isOneOf<const Values extends ReadonlyArray<string>>(value: unknown, values: Values): value is Values[number] {
	return typeof value === "string" && values.some((candidate) => candidate === value)
}

function isMessage(value: unknown): value is GetChatSession200MessagesItem {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		isOneOf(value.role, MESSAGE_ROLES) &&
		typeof value.text === "string" &&
		typeof value.createdAt === "string" &&
		isOneOf(value.outcome, MESSAGE_OUTCOMES)
	)
}

function isSession(value: unknown): value is GetChatSession200 {
	return (
		isRecord(value) &&
		Array.isArray(value.messages) &&
		value.messages.every(isMessage) &&
		(value.activeGeneration === undefined ||
			(isRecord(value.activeGeneration) && typeof value.activeGeneration.id === "string"))
	)
}

type EmbedConfiguration = {
	appearance: Readonly<Record<string, unknown>>
	isAvailable: boolean
	name: string
}

function embedConfiguration(value: unknown): EmbedConfiguration | undefined {
	if (
		!isRecord(value) ||
		typeof value.name !== "string" ||
		typeof value.isAvailable !== "boolean" ||
		!isRecord(value.appearance)
	) {
		return undefined
	}
	return { appearance: value.appearance, isAvailable: value.isAvailable, name: value.name }
}

function retryAt(response: Response, now: () => Date): string | undefined {
	const reset = response.headers.get("X-RateLimit-Reset")
	if (reset !== null && !Number.isNaN(Date.parse(reset))) return reset
	const retryAfter = response.headers.get("Retry-After")
	if (retryAfter === null) return undefined
	const seconds = Number(retryAfter)
	if (Number.isFinite(seconds) && seconds >= 0) {
		return new Date(now().getTime() + seconds * MILLISECONDS_PER_SECOND).toISOString()
	}
	if (!Number.isNaN(Date.parse(retryAfter))) return new Date(retryAfter).toISOString()
	return undefined
}

async function problemError(response: Response, signal: AbortSignal, now: () => Date): Promise<ChatTransportError> {
	if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/problem+json")) {
		return invalidResponse(response.status)
	}
	const value = await readJson(response, signal)
	if (!isRecord(value) || !isChatErrorCode(value.code) || typeof value.type !== "string") {
		return invalidResponse(response.status)
	}
	const retry = retryAt(response, now)
	return new ChatTransportError({
		code: value.code,
		type: value.type,
		status: response.status,
		...(retry === undefined ? {} : { retryAt: retry }),
	})
}

async function requireSuccess(response: Response, signal: AbortSignal, now: () => Date): Promise<void> {
	if (!response.ok) throw await problemError(response, signal, now)
}

function isMessageReference(value: unknown): value is { id: string; createdAt: string } {
	return isRecord(value) && typeof value.id === "string" && typeof value.createdAt === "string"
}

function parseAcceptedEvent(value: Record<string, unknown>): ChatEvent | undefined {
	if (
		typeof value.requestId !== "string" ||
		typeof value.generationId !== "string" ||
		!isMessageReference(value.userMessage) ||
		!isMessageReference(value.assistantMessage)
	)
		return undefined
	const event = {
		version: 1,
		type: "accepted",
		requestId: value.requestId,
		generationId: value.generationId,
		userMessage: { id: value.userMessage.id, createdAt: value.userMessage.createdAt },
		assistantMessage: { id: value.assistantMessage.id, createdAt: value.assistantMessage.createdAt },
	} satisfies ChatEventV1
	const { version: _version, ...result } = event
	return result
}

function parseDeltaEvent(value: Record<string, unknown>): ChatEvent | undefined {
	if (typeof value.assistantMessageId !== "string" || typeof value.text !== "string") return undefined
	return { type: "delta", assistantMessageId: value.assistantMessageId, text: value.text }
}

function parseToolEvent(value: Record<string, unknown>): ChatEvent | undefined {
	if (typeof value.serverName !== "string" || typeof value.toolName !== "string") return undefined
	if (value.type === "tool-start") return { type: "tool-start", serverName: value.serverName, toolName: value.toolName }
	if (!isOneOf(value.outcome, TOOL_OUTCOMES)) return undefined
	return { type: "tool-end", serverName: value.serverName, toolName: value.toolName, outcome: value.outcome }
}

function parseTerminalEvent(value: Record<string, unknown>): ChatEvent | undefined {
	if (!isOneOf(value.outcome, TERMINAL_OUTCOMES)) return undefined
	return { type: "terminal", outcome: value.outcome }
}

function parseStreamError(value: Record<string, unknown>): ChatError | undefined {
	if (!isChatErrorCode(value.code)) throw invalidResponse(HTTP_OK)
	if (typeof value.retriable !== "boolean" || typeof value.newChatAvailable !== "boolean") {
		throw invalidResponse(HTTP_OK)
	}
	if (value.retryAt !== undefined && typeof value.retryAt !== "string") return undefined
	return {
		code: value.code,
		retriable: value.retriable,
		newChatAvailable: value.newChatAvailable,
		...(value.retryAt === undefined ? {} : { retryAt: value.retryAt }),
	}
}

function parseErrorEvent(value: Record<string, unknown>): ChatEvent | undefined {
	if (!isOneOf(value.outcome, ERROR_OUTCOMES) || !isRecord(value.error)) return undefined
	const error = parseStreamError(value.error)
	return error === undefined ? undefined : { type: "error", outcome: value.outcome, error }
}

const EVENT_PARSERS = new Map<string, (value: Record<string, unknown>) => ChatEvent | undefined>([
	["accepted", parseAcceptedEvent],
	["delta", parseDeltaEvent],
	["tool-start", parseToolEvent],
	["tool-end", parseToolEvent],
	["terminal", parseTerminalEvent],
	["error", parseErrorEvent],
])

function parseChatEvent(value: unknown, eventName: string | undefined): ChatEvent | undefined {
	if (eventName !== "chat" || !isRecord(value) || value.version !== 1) return undefined
	return typeof value.type === "string" ? EVENT_PARSERS.get(value.type)?.(value) : undefined
}

export function createFetchChatTransport(options: FetchChatTransportOptions = {}): ChatTransport {
	const fetchImplementation = options.fetch ?? globalThis.fetch
	const getPagePath =
		options.getPagePath ??
		(() => {
			const pagePath = globalThis.location?.pathname
			return pagePath?.startsWith("/") ? pagePath : undefined
		})
	const now = options.now ?? (() => new Date())

	return {
		async loadConfiguration(input) {
			const response = await fetchImplementation(
				endpoint(input.apiUrl, `/api/embed-config/${encodeURIComponent(input.embedToken)}`),
				{ method: "GET", signal: input.signal, headers: JSON_HEADERS },
			)
			await requireSuccess(response, input.signal, now)
			const value = await readJson(response, input.signal)
			const configuration = embedConfiguration(value)
			if (configuration === undefined) throw invalidResponse(response.status)
			return {
				title: configuration.name,
				appearance: configuration.appearance,
				isAvailable: configuration.isAvailable,
			}
		},

		async loadSession(input) {
			const response = await fetchImplementation(endpoint(input.apiUrl, "/api/chat/session"), {
				method: "GET",
				signal: input.signal,
				headers: { ...JSON_HEADERS, Authorization: `Bearer ${input.credential}` },
			})
			await requireSuccess(response, input.signal, now)
			const value = await readJson(response, input.signal)
			if (!isSession(value)) throw invalidResponse(response.status)
			return { messages: value.messages, activeGeneration: value.activeGeneration }
		},

		async sendMessage(input) {
			const pagePath = getPagePath()
			const body = {
				requestId: input.requestId,
				text: input.text,
				...(pagePath === undefined ? {} : { pagePath }),
			} satisfies SendChatMessageBody
			const response = await fetchImplementation(
				endpoint(input.apiUrl, `/api/chat/${encodeURIComponent(input.embedToken)}/messages`),
				{
					method: "POST",
					signal: input.signal,
					headers: { ...SSE_POST_HEADERS, Authorization: `Bearer ${input.credential}` },
					body: JSON.stringify(body),
				},
			)
			await requireSuccess(response, input.signal, now)
			if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream") || !response.body) {
				throw invalidResponse(response.status)
			}
			return parseSseStream(responseChunks(response.body, input.signal), parseChatEvent)
		},

		async cancelResponse(input) {
			const body = (
				input.generationId === undefined ? {} : { generationId: input.generationId }
			) satisfies CancelChatGenerationBody
			const response = await fetchImplementation(endpoint(input.apiUrl, "/api/chat/cancel"), {
				method: "POST",
				signal: input.signal,
				headers: { ...JSON_POST_HEADERS, Authorization: `Bearer ${input.credential}` },
				body: JSON.stringify(body),
			})
			await requireSuccess(response, input.signal, now)
		},
	}
}
