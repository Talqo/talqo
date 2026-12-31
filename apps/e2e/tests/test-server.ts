import path from "node:path"

import { orderAction } from "./fixtures/page-order"

type ChatMessage = { content: unknown; role: string }
type CompletionRequest = {
	messages?: unknown
	model?: unknown
	stream?: unknown
	tools?: Array<{ function: { name: string; description?: string } }>
}
type PendingStream = { release(): void }

type ProviderState = {
	requests: Array<{ messages: Array<ChatMessage>; model: string; toolNames: Array<string> }>
	pendingStreams: Array<PendingStream>
	doclingTasks: Map<string, Array<string>>
	nextTaskId: number
	sitemapHits: number
}
const encoder = new TextEncoder()
const TESTED_CHAT_MODELS = new Set(["chat-model", "chat-model-next", "small-manual-model"])

function isChatMessage(value: unknown): value is ChatMessage {
	return (
		typeof value === "object" &&
		value !== null &&
		"role" in value &&
		typeof value.role === "string" &&
		"content" in value
	)
}

function text(message: ChatMessage | undefined): string {
	if (typeof message?.content !== "string") return ""
	// The API embeds retrieved context before the raw user text, site-context prefix included.
	return message.content
		.replace(/^Site context:\nCurrent page path: \/[^\n]*\n\n---\n/, "")
		.replace(/\n\nQuestion: Site context:\nCurrent page path: \/[^\n]*\n\n---\n/, "\n\nQuestion: ")
}

function event(data: unknown): Uint8Array {
	return encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
}

function completionChunk(id: string, content: string, finishReason: string | null = null) {
	return {
		id,
		object: "chat.completion.chunk",
		created: 1_789_200_000,
		model: "chat-model",
		choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finishReason }],
	}
}

function waitForRelease(signal: AbortSignal, pendingStreams: Array<PendingStream>): Promise<"aborted" | "released"> {
	return new Promise((resolve) => {
		let settled = false
		const pending: PendingStream = {
			release() {
				if (settled) return
				settled = true
				signal.removeEventListener("abort", abort)
				resolve("released")
			},
		}
		const abort = () => {
			if (settled) return
			settled = true
			const index = pendingStreams.indexOf(pending)
			if (index >= 0) pendingStreams.splice(index, 1)
			resolve("aborted")
		}
		pendingStreams.push(pending)
		if (signal.aborted) abort()
		else signal.addEventListener("abort", abort, { once: true })
	})
}

function answerFor(messages: Array<ChatMessage>): { chunks: Array<string>; delayed: boolean } {
	const webmcpResult = messages.find(
		(message) =>
			message.role === "tool" && typeof message.content === "string" && message.content.includes('"Everyday T-shirt"'),
	)
	if (webmcpResult) return { chunks: ["Found the Everyday T-shirt."], delayed: false }
	const latest = text(messages.at(-1))
	if (messages.at(-1)?.role === "tool" || latest === "Remember the page result") {
		const output = messages.find(
			(message) =>
				message.role === "tool" && typeof message.content === "string" && message.content.includes('"pageText"'),
		)
		if (!output || typeof output.content !== "string") throw new Error("The page result did not reach the model")
		const result = JSON.parse(output.content) as { pageText: string }
		return { chunks: [`Page says ${result.pageText}.`], delayed: false }
	}
	if (latest === "Give me the first answer") return { chunks: ["First streame", "d answer", "."], delayed: true }
	if (latest === "Where is my order?") return { chunks: ["It ships **tomorrow**."], delayed: false }
	if (
		latest === "What is the verification hatch code?" ||
		latest.endsWith("\n\nQuestion: What is the verification hatch code?")
	) {
		const grounded = messages.some((message) => text(message).includes("LANTERN-7429"))
		return {
			chunks: [grounded ? "The verification hatch code is **LANTERN-7429**." : "The website answer is missing."],
			delayed: false,
		}
	}
	if (latest === "Stream until I cancel") {
		return { chunks: ["Cancellation partial output remains visible"], delayed: true }
	}
	if (latest === "Record this turn") return { chunks: ["Recorded answer."], delayed: false }
	if (latest === "Prove you received the earlier turn") {
		return { chunks: ["Second streamed answer."], delayed: false }
	}
	return { chunks: ["Unexpected fake provider request."], delayed: false }
}

function streamCompletion(
	request: Request,
	messages: Array<ChatMessage>,
	state: ProviderState,
	tools: CompletionRequest["tools"],
): Response {
	const requestIndex = state.requests.length
	const id = `chatcmpl-e2e-${requestIndex}`
	const asksForPage = text(messages.at(-1)) === "Read this page"
	const ordering = messages.some(
		(message) => message.role === "user" && text(message).startsWith("Buy two large T-shirts"),
	)
	const order = ordering ? orderAction(messages) : undefined
	const asksForWebmcp = text(messages.at(-1)) === "Find the everyday T-shirt"
	let clientTool: NonNullable<CompletionRequest["tools"]>[number] | undefined
	if (ordering && order?.input != null)
		clientTool = tools?.find((entry) => entry.function.description?.includes("Observe and operate"))
	else if (asksForPage)
		clientTool = tools?.find((entry) => entry.function.description?.includes("Read the host page title"))
	else if (asksForWebmcp) clientTool = tools?.find((entry) => entry.function.description?.includes("find_product"))
	if (asksForPage && !clientTool) throw new Error("The SDK client tool manifest did not reach the provider")
	if (asksForWebmcp && !clientTool) throw new Error("The WebMCP tool manifest did not reach the provider")
	const stockTool = asksForPage ? tools?.find((entry) => entry.function.name.endsWith("get_stock_level")) : undefined
	let answer: ReturnType<typeof answerFor>
	if (order?.answer) answer = { chunks: [order.answer], delayed: false }
	else if (clientTool) answer = { chunks: [], delayed: false }
	else answer = answerFor(messages)
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			void (async () => {
				try {
					if (clientTool) {
						const calls = [
							{
								index: 0,
								id: ordering ? `page-call-${requestIndex}` : "page-call",
								type: "function",
								function: {
									name: clientTool.function.name,
									arguments: JSON.stringify(order?.input ?? (asksForWebmcp ? { query: "everyday T-shirt" } : {})),
								},
							},
						]
						if (stockTool)
							calls.push({
								index: 1,
								id: "stock-call",
								type: "function",
								function: { name: stockTool.function.name, arguments: '{"sku":"TALQO-TEA-001"}' },
							})
						controller.enqueue(
							event({
								...completionChunk(id, ""),
								choices: [{ index: 0, delta: { tool_calls: calls }, finish_reason: "tool_calls" }],
							}),
						)
						controller.enqueue(encoder.encode("data: [DONE]\n\n"))
						controller.close()
						return
					}
					controller.enqueue(event(completionChunk(id, answer.chunks[0] ?? "")))
					if (answer.delayed && (await waitForRelease(request.signal, state.pendingStreams)) === "aborted") {
						controller.error(request.signal.reason ?? new Error("Provider request cancelled"))
						return
					}
					for (const chunk of answer.chunks.slice(1)) controller.enqueue(event(completionChunk(id, chunk)))
					controller.enqueue(event(completionChunk(id, "", "stop")))
					controller.enqueue(
						event({
							id,
							object: "chat.completion.chunk",
							created: 1_789_200_000,
							model: "chat-model",
							choices: [],
							usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
						}),
					)
					controller.enqueue(encoder.encode("data: [DONE]\n\n"))
					controller.close()
				} catch (error) {
					controller.error(error)
				}
			})()
		},
	})
	return new Response(body, {
		headers: {
			"cache-control": "no-cache",
			"content-type": "text/event-stream; charset=utf-8",
		},
	})
}

export async function createTestServer(): Promise<Bun.Server<undefined>> {
	const toolsBuild = await Bun.build({
		entrypoints: [path.join(import.meta.dirname, "fixtures/client-tools.ts")],
		target: "browser",
		format: "esm",
	})
	if (!toolsBuild.success || !toolsBuild.outputs[0]) throw new Error("Could not build the browser tool fixture")
	const sdkBuild = await Bun.build({
		entrypoints: [path.join(import.meta.dirname, "fixtures/sdk-ui.ts")],
		target: "browser",
		format: "esm",
		plugins: [
			{
				name: "published-sdk",
				setup(build) {
					build.onResolve({ filter: /^@talqo\/sdk$/ }, () => ({
						path: path.resolve(import.meta.dirname, "../../../packages/sdk/dist/index.js"),
					}))
				},
			},
		],
	})
	if (!sdkBuild.success || !sdkBuild.outputs[0]) throw new Error("Could not build the custom SDK UI")
	const shopBuild = await Bun.build({
		entrypoints: [path.resolve(import.meta.dirname, "../../widget/src/dev-shop.ts")],
		target: "browser",
		format: "esm",
	})
	const pageToolBuild = await Bun.build({
		entrypoints: [path.resolve(import.meta.dirname, "../../../packages/sdk/src/page-tool/page-tool.ts")],
		target: "browser",
		format: "esm",
	})
	if (!shopBuild.success || !shopBuild.outputs[0] || !pageToolBuild.success || !pageToolBuild.outputs[0])
		throw new Error("Could not build page-tool browser fixtures")
	const state: ProviderState = {
		requests: [],
		pendingStreams: [],
		doclingTasks: new Map(),
		nextTaskId: 0,
		sitemapHits: 0,
	}
	const mcpHeaders: Array<string | null> = []
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		routes: {
			"/client-tools.js": new Response(toolsBuild.outputs[0], { headers: { "content-type": "text/javascript" } }),
			"/sdk-ui.js": new Response(sdkBuild.outputs[0], { headers: { "content-type": "text/javascript" } }),
			"/dev-shop.js": new Response(shopBuild.outputs[0], { headers: { "content-type": "text/javascript" } }),
			"/packages/sdk/src/page-tool/page-tool.js": new Response(pageToolBuild.outputs[0], {
				headers: { "content-type": "text/javascript" },
			}),
			"/": new Response(Bun.file(path.join(import.meta.dirname, "fixtures/host.html"))),
			"/widget.js": new Response(Bun.file(path.resolve(import.meta.dirname, "../../widget/dist/widget.js")), {
				headers: { "content-type": "text/javascript" },
			}),
			"/widget-chat.js": new Response(Bun.file(path.resolve(import.meta.dirname, "../../widget/dist/widget-chat.js")), {
				headers: { "content-type": "text/javascript" },
			}),
		},
		async fetch(request) {
			const { pathname } = new URL(request.url)
			if (pathname === "/robots.txt") {
				return new Response("User-agent: *\nAllow: /knowledge/\nDisallow: /\n", {
					headers: { "Content-Type": "text/plain" },
				})
			}
			if (pathname === "/knowledge/" || pathname === "/knowledge/index.html") {
				return new Response(Bun.file(path.join(import.meta.dirname, "fixtures/knowledge-index.html")), {
					headers: { "Content-Type": "text/html; charset=utf-8" },
				})
			}
			if (pathname === "/knowledge/sitemap.xml") {
				state.sitemapHits += 1
				const sitemap = await Bun.file(path.join(import.meta.dirname, "fixtures/knowledge-sitemap.xml")).text()
				return new Response(sitemap.replaceAll("http://talqo.fixture", new URL(request.url).origin), {
					headers: { "Content-Type": "application/xml" },
				})
			}
			if (pathname === "/health") return Response.json({ status: "ok" })
			if (pathname === "/mcp-unavailable") {
				mcpHeaders.push(request.headers.get("X-E2E-Key"))
				return new Response("MCP unavailable", { status: 503 })
			}
			if (pathname === "/control/mcp-headers" && request.method === "GET") return Response.json({ headers: mcpHeaders })
			if (pathname === "/v1/chunk/hybrid/file/async" && request.method === "POST") {
				const form = await request.formData()
				const file = form.get("files")
				const contents = file instanceof File ? await file.text() : ""
				const chunks = contents.includes("LANTERN-7429")
					? ["The Talqo verification hatch code is LANTERN-7429."]
					: ["Reader guide"]
				state.nextTaskId += 1
				const taskId = `docling-${state.nextTaskId}`
				state.doclingTasks.set(taskId, chunks)
				return Response.json({ task_id: taskId })
			}
			if (pathname.startsWith("/v1/status/poll/")) return Response.json({ task_status: "success" })
			if (pathname.startsWith("/v1/result/")) {
				const chunks = state.doclingTasks.get(pathname.slice("/v1/result/".length)) ?? ["Reader guide"]
				return Response.json({ chunks: chunks.map((chunk) => ({ text: chunk })) })
			}
			if (pathname === "/v1/embeddings" && request.method === "POST") {
				const body: unknown = await request.json()
				if (
					body === null ||
					typeof body !== "object" ||
					!("input" in body) ||
					!Array.isArray(body.input) ||
					!body.input.every((input: unknown) => typeof input === "string") ||
					!("model" in body) ||
					(body.model !== "embedding-model" && body.model !== "embedding-model-next")
				) {
					return Response.json({ error: "Expected an embedding model request with text inputs" }, { status: 400 })
				}
				return Response.json({
					object: "list",
					model: body.model,
					data: body.input.map((_, index) => ({ object: "embedding", index, embedding: [1, 0, 0] })),
					usage: { prompt_tokens: 1, total_tokens: 1 },
				})
			}
			if (pathname === "/v1/models") {
				return Response.json({
					data: [
						{ id: "chat-model" },
						{ id: "chat-model-next" },
						{ id: "embedding-model" },
						{ id: "embedding-model-next" },
					],
				})
			}
			if (pathname === "/control/requests" && request.method === "GET")
				return Response.json({ requests: state.requests })
			if (pathname === "/control/sitemap-hits" && request.method === "GET")
				return Response.json({ hits: state.sitemapHits })
			if (pathname === "/control/reset" && request.method === "POST") {
				for (const pending of state.pendingStreams.splice(0)) pending.release()
				state.requests.length = 0
				state.doclingTasks.clear()
				state.sitemapHits = 0
				mcpHeaders.length = 0
				return new Response(null, { status: 204 })
			}
			if (pathname === "/control/release" && request.method === "POST") {
				const pending = state.pendingStreams.shift()
				if (!pending) return Response.json({ error: "No provider stream is waiting" }, { status: 409 })
				pending.release()
				return new Response(null, { status: 204 })
			}
			if (pathname === "/v1/chat/completions" && request.method === "POST") {
				const body: unknown = await request.json()
				if (body === null || typeof body !== "object")
					return Response.json({ error: "Invalid request" }, { status: 400 })
				const completion = body as CompletionRequest
				if (
					completion.stream !== true &&
					typeof completion.model === "string" &&
					TESTED_CHAT_MODELS.has(completion.model) &&
					Array.isArray(completion.messages) &&
					completion.messages.every(isChatMessage)
				) {
					return Response.json({
						id: "configuration-test",
						object: "chat.completion",
						created: 1,
						model: completion.model,
						choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
					})
				}
				if (
					completion.model !== "chat-model" ||
					completion.stream !== true ||
					!Array.isArray(completion.messages) ||
					!completion.messages.every(isChatMessage)
				) {
					return Response.json({ error: "Expected a streaming chat-model request with messages" }, { status: 400 })
				}
				const messages = structuredClone(completion.messages)
				state.requests.push({
					model: completion.model,
					messages,
					toolNames: completion.tools?.map((entry) => entry.function.name) ?? [],
				})
				return streamCompletion(request, messages, state, completion.tools)
			}
			return new Response("Not found", { status: 404 })
		},
	})
}
