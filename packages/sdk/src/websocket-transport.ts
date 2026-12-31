import { z } from "zod"

import type { ClientToolRegistry } from "./client-tools.ts"
import type { ClientToolManifest, WebMcpToolManifest } from "./generated/models"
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

type SendMessageInput = Parameters<ChatTransport["sendMessage"]>[0]
type ToolOutcome = { type: "tool-result"; output: unknown } | { type: "tool-error"; error: string }

type WebMcpState = { manifest: WebMcpToolManifest | undefined; names: Set<string> }

function namesOf(manifest: WebMcpToolManifest | undefined): Set<string> {
	return new Set((manifest ?? []).map((definition) => definition.name))
}

function isWebMcpActive(input: SendMessageInput, webMcpTools: WebMcpTools | undefined): boolean {
	return input.webMcpTools !== undefined && webMcpTools !== undefined
}

function buildStartFrame(
	input: SendMessageInput,
	manifest: ClientToolManifest,
	webMcpManifest: WebMcpToolManifest | undefined,
): string {
	return JSON.stringify({
		version: 1,
		type: input.resume ? "resume" : "start",
		credential: input.credential,
		...(!input.resume && {
			requestId: input.requestId,
			text: input.text,
			tools: manifest,
		}),
		...(webMcpManifest && { webMcpTools: webMcpManifest }),
		...(input.pageSession && { pageSession: input.pageSession }),
	})
}

function subscribeWebMcpReplacements(args: {
	webMcpTools: WebMcpTools | undefined
	active: boolean
	state: WebMcpState
	ws: WebSocket
	started: () => boolean
	signal: AbortSignal
}): (() => void) | undefined {
	if (!args.active) return undefined
	return args.webMcpTools?.subscribe((replacement) => {
		args.state.manifest = replacement
		args.state.names = namesOf(replacement)
		if (args.started() && args.ws.readyState === WebSocket.OPEN && !args.signal.aborted)
			args.ws.send(JSON.stringify({ version: 1, type: "webmcp-tools", tools: replacement }))
	})
}

type ToolDispatch = {
	dispatched: Set<string>
	fixedNames: Set<string>
	webMcpState: WebMcpState
	tools: Pick<ClientToolRegistry, "execute">
	webMcpTools: WebMcpTools | undefined
	webMcpActive: boolean
	signal: AbortSignal
	pageSession: string | undefined
	sendOutcome: (toolCallId: string, result: ToolOutcome) => void
}

function isAdvertisedTool(dispatch: ToolDispatch, name: string): boolean {
	return dispatch.fixedNames.has(name) || dispatch.webMcpState.names.has(name)
}

function toolCallLimit(dispatch: ToolDispatch): number {
	const websiteAction =
		dispatch.fixedNames.has("talqo_page") || dispatch.webMcpState.names.size > 0 || dispatch.pageSession !== undefined
	return websiteAction ? PAGE_TOOL_CALL_LIMIT : CLIENT_TOOL_CALL_LIMIT
}

async function executeDispatchedTool(dispatch: ToolDispatch, frame: ToolCallFrame): Promise<unknown> {
	const webMcpKnown = dispatch.webMcpTools?.has(frame.toolName) === true
	if (!webMcpKnown && !isAdvertisedTool(dispatch, frame.toolName)) throw new Error("Unadvertised client tool")
	if (dispatch.dispatched.size >= toolCallLimit(dispatch)) throw new Error("Client tool call limit reached")
	dispatch.dispatched.add(frame.toolCallId)
	if (dispatch.webMcpTools?.has(frame.toolName)) return dispatch.webMcpTools.execute(frame, dispatch.signal)
	return dispatch.tools.execute(frame, dispatch.signal)
}

async function settleToolOutcome(dispatch: ToolDispatch, frame: ToolCallFrame, result: ToolOutcome): Promise<void> {
	if (dispatch.webMcpActive) await dispatch.webMcpTools?.flush()
	dispatch.sendOutcome(frame.toolCallId, result)
}

function dispatchToolCall(dispatch: ToolDispatch, frame: ToolCallFrame): void {
	if (dispatch.signal.aborted || dispatch.dispatched.has(frame.toolCallId)) return
	void executeDispatchedTool(dispatch, frame).then(
		(output) => settleToolOutcome(dispatch, frame, { type: "tool-result", output }),
		() => settleToolOutcome(dispatch, frame, { type: "tool-error", error: "Website tool failed" }),
	)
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
			const webMcpActive = isWebMcpActive(input, webMcpTools)
			const webMcpState: WebMcpState = { manifest: input.webMcpTools, names: namesOf(input.webMcpTools) }
			const storageKey = pageContinuationKey(input.apiUrl, input.embedToken)
			const toolController = new AbortController()
			const unsubscribeWebMcp = subscribeWebMcpReplacements({
				webMcpTools,
				active: webMcpActive,
				state: webMcpState,
				ws,
				started: () => started,
				signal: toolController.signal,
			})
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
			ws.addEventListener(
				"open",
				() => {
					ws.send(buildStartFrame(input, manifest, webMcpState.manifest))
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
			const dispatch: ToolDispatch = {
				dispatched,
				fixedNames,
				webMcpState,
				tools,
				webMcpTools,
				webMcpActive,
				signal: toolController.signal,
				pageSession: input.pageSession,
				sendOutcome: sendToolOutcome,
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
					dispatchToolCall(dispatch, frame)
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
