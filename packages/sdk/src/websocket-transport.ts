import { z } from "zod"

import type { ClientToolRegistry } from "./client-tools.ts"
import type { ClientToolManifest } from "./generated/models"
import type { ChatErrorCode, ChatEvent, ChatTransport } from "./types.ts"
import type { WebMcpTools } from "./webmcp.ts"

import { CLIENT_TOOL_CALL_LIMIT } from "./client-tools.ts"
import { ChatServerFrameV1 } from "./generated/models/chatServerFrameV1.zod.ts"
import { type ChatHttpOptions, ChatTransportError, createChatHttpClient } from "./http-client.ts"
import { isChatErrorCode } from "./types.ts"

const SOCKET_BUFFER_BYTES = 8_388_608
const CANCEL_TIMEOUT_MS = 5000
const PAGE_TOOL_CALL_LIMIT = 64
const encoder = new TextEncoder()
const continuationSchema = z.object({
	credential: z.uuid(),
	requestId: z.uuid(),
	generationId: z.string().min(1),
	pageSession: z.uuid(),
	text: z.string(),
})
export type PageContinuation = z.infer<typeof continuationSchema>
function pageContinuationKey(apiUrl: string, embedToken: string): string {
	return `talqo:page-turn:${apiUrl}:${embedToken}`
}
export function canStorePageContinuation(): boolean {
	try {
		const key = `talqo:page-storage-check:${crypto.randomUUID()}`
		sessionStorage.setItem(key, "1")
		const available = sessionStorage.getItem(key) === "1"
		sessionStorage.removeItem(key)
		return available
	} catch {
		return false
	}
}
export function removePageContinuation(apiUrl: string, embedToken: string): void {
	try {
		sessionStorage.removeItem(pageContinuationKey(apiUrl, embedToken))
	} catch {
		console.warn("TalqoSDK: page continuation storage unavailable")
	}
}
export function readPageContinuation(apiUrl: string, embedToken: string): PageContinuation | undefined {
	try {
		const serialized = sessionStorage.getItem(pageContinuationKey(apiUrl, embedToken))
		if (!serialized) return undefined
		return continuationSchema.parse(JSON.parse(serialized))
	} catch {
		removePageContinuation(apiUrl, embedToken)
		return undefined
	}
}

async function settlesWithin(promise: Promise<void>, milliseconds: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined
	await Promise.race([
		promise,
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, milliseconds)
		}),
	])
	clearTimeout(timer)
}

type ServerFrame = ReturnType<typeof ChatServerFrameV1.parse>
type ToolCallFrame = Extract<ServerFrame, { type: "tool-call" }>
type EventFrame = Exclude<ServerFrame, { type: "rejected" | "tool-call" }>

function validateErrorCode(code: string): ChatErrorCode {
	if (!isChatErrorCode(code)) throw new Error("Invalid chat error code")
	return code
}

function parseChatEvent(frame: EventFrame): ChatEvent {
	const { version: _version, ...message } = frame
	return message.type === "error"
		? { ...message, error: { ...message.error, code: validateErrorCode(message.error.code) } }
		: message
}

type WebSocketTransportOptions = ChatHttpOptions & {
	/** How long to wait for the server to confirm the turn's outcome after Stop. */
	cancelTimeoutMs?: number
	webMcpTools?: WebMcpTools
}

export function createWebSocketChatTransport(
	tools: Pick<ClientToolRegistry, "manifest" | "execute">,
	options: WebSocketTransportOptions = {},
): ChatTransport {
	const http = createChatHttpClient(options)
	const cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS
	const webMcpTools = options.webMcpTools
	const activeSends = new Map<string, () => Promise<void>>()
	return {
		...http,
		async sendMessage(input) {
			if (activeSends.has(input.credential)) throw new Error("A chat connection is already active")
			let stopRequested = false
			activeSends.set(input.credential, async () => {
				stopRequested = true
			})
			let manifest: ClientToolManifest
			let ws: WebSocket
			try {
				manifest = input.tools ?? (await tools.manifest())
				input.signal.throwIfAborted()
				if (stopRequested) throw new Error("Chat send cancelled before connection")
				const url = new URL(input.apiUrl)
				url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
				url.pathname = `/api/chat/${encodeURIComponent(input.embedToken)}/socket`
				url.search = ""
				url.hash = ""
				ws = new WebSocket(url)
			} catch (error) {
				activeSends.delete(input.credential)
				throw error
			}
			const queue: Array<{ event: ChatEvent; bytes: number }> = []
			// Index instead of shift: draining a large frame burst must not re-index the array per event.
			let queueHead = 0
			let bufferedBytes = 0
			let wake: (() => void) | undefined
			let failure: ChatTransportError | undefined
			let closed = false
			let started = false
			let terminal = false
			// A rejection ends the turn before any terminal event reaches the consumer.
			let delivered = false
			let accepted = false
			const dispatched = new Set<string>()
			const fixedNames = new Set(manifest.map((definition) => definition.name))
			const webMcpActive = input.webMcpTools !== undefined && webMcpTools !== undefined
			let currentWebMcpManifest = input.webMcpTools
			let webMcpNames = new Set((currentWebMcpManifest ?? []).map((definition) => definition.name))
			let unsubscribeWebMcp: (() => void) | undefined
			function isAdvertised(name: string): boolean {
				return fixedNames.has(name) || webMcpNames.has(name)
			}
			function subscribeWebMcpReplacements(): void {
				if (!webMcpActive) return
				unsubscribeWebMcp = webMcpTools?.subscribe((replacement) => {
					currentWebMcpManifest = replacement
					webMcpNames = new Set(replacement.map((definition) => definition.name))
					if (started && ws.readyState === WebSocket.OPEN && !toolController.signal.aborted)
						ws.send(JSON.stringify({ version: 1, type: "webmcp-tools", tools: replacement }))
				})
			}
			subscribeWebMcpReplacements()
			const storageKey = pageContinuationKey(input.apiUrl, input.embedToken)
			const toolController = new AbortController()
			const listeners = new AbortController()
			const acceptance = Promise.withResolvers<void>()
			const settled = Promise.withResolvers<void>()
			function recordStopFailure(): void {
				if (stopRequested && !delivered) failure ??= new ChatTransportError({ code: "cancel-failed" })
			}
			function rejectAcceptance(): void {
				if (!accepted) acceptance.reject(failure ?? new ChatTransportError({ code: "transport-error" }))
			}
			function close() {
				if (closed) return
				closed = true
				unsubscribeWebMcp?.()
				listeners.abort()
				toolController.abort()
				ws.close()
				input.signal.removeEventListener("abort", close)
				activeSends.delete(input.credential)
				recordStopFailure()
				// Settle the send before the cancel wait so the client observes the rejection first.
				rejectAcceptance()
				wake?.()
				settled.resolve()
			}
			input.signal.addEventListener("abort", close, { once: true })
			activeSends.set(input.credential, async () => {
				stopRequested = started && !terminal
				toolController.abort()
				if (stopRequested && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify({ version: 1, type: "cancel" }))
					await settlesWithin(settled.promise, cancelTimeoutMs)
				}
				close()
				// Surface the specific rejection or transport error; a generic cancel-failed is only the fallback.
				if (stopRequested && !delivered && failure) throw failure
			})
			function startFrame(): string {
				return JSON.stringify({
					version: 1,
					type: input.resume ? "resume" : "start",
					credential: input.credential,
					...(!input.resume && {
						requestId: input.requestId,
						text: input.text,
						tools: manifest,
					}),
					...(currentWebMcpManifest && { webMcpTools: currentWebMcpManifest }),
					...(input.pageSession && { pageSession: input.pageSession }),
				})
			}
			ws.addEventListener(
				"open",
				() => {
					ws.send(startFrame())
					started = true
				},
				{ signal: listeners.signal },
			)
			ws.addEventListener(
				"error",
				() => {
					failure = new ChatTransportError({ code: "transport-error" })
					close()
				},
				{ signal: listeners.signal },
			)
			ws.addEventListener("close", close, { signal: listeners.signal })
			function rejectFrame(frame: Extract<ServerFrame, { type: "rejected" }>): void {
				failure = new ChatTransportError({
					code: isChatErrorCode(frame.code) ? frame.code : "invalid-response",
					status: frame.status,
					retryAt: frame.retryAt,
				})
				terminal = !accepted
				close()
			}
			function acceptFrame(frame: Extract<ServerFrame, { type: "accepted" }>): void {
				if (accepted) throw new Error("Duplicate acceptance")
				if (input.pageSession) {
					try {
						sessionStorage.setItem(
							storageKey,
							JSON.stringify({
								credential: input.credential,
								requestId: input.requestId,
								generationId: frame.generationId,
								text: input.text,
								pageSession: input.pageSession,
							}),
						)
					} catch {
						throw new ChatTransportError({ code: "storage-unavailable" })
					}
				}
				accepted = true
				acceptance.resolve()
			}
			function sendToolOutcome(
				toolCallId: string,
				result: { type: "tool-result"; output: unknown } | { type: "tool-error"; error: string },
			) {
				if (toolController.signal.aborted || ws.readyState !== WebSocket.OPEN) return
				ws.send(JSON.stringify({ version: 1, toolCallId, ...result }))
			}
			function dispatchToolCall(frame: ToolCallFrame): void {
				if (toolController.signal.aborted || dispatched.has(frame.toolCallId)) return
				const websiteActionLimit =
					fixedNames.has("talqo_page") || webMcpNames.size > 0 || input.pageSession !== undefined
				void (async () => {
					const webMcpKnown = webMcpTools?.has(frame.toolName) === true
					if (!webMcpKnown && !isAdvertised(frame.toolName)) throw new Error("Unadvertised client tool")
					if (dispatched.size >= (websiteActionLimit ? PAGE_TOOL_CALL_LIMIT : CLIENT_TOOL_CALL_LIMIT))
						throw new Error("Client tool call limit reached")
					dispatched.add(frame.toolCallId)
					if (webMcpTools?.has(frame.toolName)) return webMcpTools.execute(frame, toolController.signal)
					return tools.execute(frame, toolController.signal)
				})().then(
					async (output) => {
						if (webMcpActive) await webMcpTools.flush()
						sendToolOutcome(frame.toolCallId, { type: "tool-result", output })
					},
					async () => {
						if (webMcpActive) await webMcpTools.flush()
						sendToolOutcome(frame.toolCallId, { type: "tool-error", error: "Website tool failed" })
					},
				)
			}
			function enqueue(frame: EventFrame, bytes: number): void {
				const parsed = parseChatEvent(frame)
				queue.push({ event: parsed, bytes })
				bufferedBytes += bytes
				if (parsed.type === "terminal" || parsed.type === "error") {
					if (input.pageSession) removePageContinuation(input.apiUrl, input.embedToken)
					terminal = true
					delivered = true
					toolController.abort()
					settled.resolve()
				}
				wake?.()
			}
			function handleFrame(frame: ServerFrame, bytes: number): void {
				if (frame.type === "rejected") {
					rejectFrame(frame)
					return
				}
				if (frame.type === "accepted") acceptFrame(frame)
				else if (!accepted) throw new Error("Chat frame before acceptance")
				if (frame.type === "tool-call") {
					dispatchToolCall(frame)
					return
				}
				enqueue(frame, bytes)
			}
			ws.addEventListener(
				"message",
				(event: MessageEvent<unknown>) => {
					if (terminal) return
					try {
						if (typeof event.data !== "string") throw new Error("Binary chat frame")
						const bytes = encoder.encode(event.data).length
						if (bytes + bufferedBytes > SOCKET_BUFFER_BYTES) throw new Error("Chat buffer limit exceeded")
						handleFrame(ChatServerFrameV1.parse(JSON.parse(event.data)), bytes)
					} catch (error) {
						failure = error instanceof ChatTransportError ? error : new ChatTransportError({ code: "invalid-response" })
						close()
					}
				},
				{ signal: listeners.signal },
			)
			await acceptance.promise
			return {
				[Symbol.asyncIterator]() {
					return {
						async next(): Promise<IteratorResult<ChatEvent>> {
							while (true) {
								const entry = queue[queueHead]
								if (entry) {
									queueHead += 1
									bufferedBytes -= entry.bytes
									if (queueHead === queue.length) {
										queue.length = 0
										queueHead = 0
									}
									return { done: false, value: entry.event }
								}
								if (failure) throw failure
								if (closed || terminal) {
									close()
									return { done: true, value: undefined }
								}
								await new Promise<void>((resolve) => {
									wake = resolve
								})
							}
						},
						async return(): Promise<IteratorResult<ChatEvent>> {
							close()
							return { done: true, value: undefined }
						},
					}
				},
			}
		},
		async cancelResponse(input) {
			const stop = activeSends.get(input.credential)
			if (stop) await stop()
			else await http.cancelResponse(input)
		},
	}
}
