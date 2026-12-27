import { tool, type ToolSet } from "ai"
import { z } from "zod"

import type { ClientToolRegistry } from "./client-tools.ts"
import type { ChatServerFrameV1, WebMcpToolManifest } from "./generated/models"

import { captureClientTools } from "./client-tools.ts"

const WEBMCP_TOOL_LIMIT = 32
const DISCOVERY_TIMEOUT_MS = 5000
const DESCRIPTION_CHARACTERS = 4096
const DISPLAY_NAME_CHARACTERS = 128
const TOOL_NAME_CHARACTERS = 64
const MANIFEST_BYTES = 131_072
const encoder = new TextEncoder()

type WebMcpTool = {
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly inputSchema?: unknown
	readonly outputSchema?: unknown
	readonly origin?: string
	readonly annotations?: { readonly debugging?: boolean }
}

type WebMcpModelContext = {
	getTools(): Promise<Array<WebMcpTool>>
	executeTool(tool: WebMcpTool, input: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>
	addEventListener?(type: string, listener: () => void): void
	removeEventListener?(type: string, listener: () => void): void
}

export type WebMcpTools = {
	readonly supported: boolean
	activate(): boolean
	dispose(): void
	manifest(): Promise<WebMcpToolManifest>
	has(toolName: string): boolean
	execute(request: Extract<ChatServerFrameV1, { type: "tool-call" }>, signal: AbortSignal): Promise<unknown>
	subscribe(listener: (manifest: WebMcpToolManifest) => void): () => void
	flush(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function modelContext(): WebMcpModelContext | undefined {
	if (typeof document === "undefined") return undefined
	const context = (document as { modelContext?: unknown }).modelContext
	if (!isRecord(context) || typeof context.getTools !== "function" || typeof context.executeTool !== "function")
		return undefined
	return context as WebMcpModelContext
}

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error("WebMCP discovery timed out")), milliseconds)
	})
	try {
		return await Promise.race([promise, timeout])
	} finally {
		clearTimeout(timer)
	}
}

function parseResult(result: unknown): unknown {
	if (result === null || result === undefined) throw new Error("Website tool unavailable")
	if (typeof result !== "string") return result
	try {
		const parsed: unknown = JSON.parse(result)
		return typeof parsed === "string" ? result : parsed
	} catch {
		return result
	}
}

export function createWebMcpTools(options: { reservedNames?: Iterable<string> } = {}): WebMcpTools {
	const context = modelContext()
	const reserved = new Set(options.reservedNames)
	const listeners = new Set<(manifest: WebMcpToolManifest) => void>()
	let active = false
	let disposed = false
	let discovered = false
	let counter = 0
	let refreshPromise: Promise<void> | undefined
	let dirty = false
	type Snapshot = { manifest: WebMcpToolManifest; registry: ClientToolRegistry; previous?: Snapshot }
	let snapshot: Snapshot = {
		manifest: [],
		registry: captureClientTools({}),
	}
	function onToolChange(): void {
		void refresh()
	}
	function uniqueName(siteName: string, taken: Set<string>): string {
		for (;;) {
			counter++
			const prefix = `webmcp_${counter}_`
			const base = siteName.replaceAll(/[^A-Za-z0-9_-]/g, "_").slice(0, TOOL_NAME_CHARACTERS - prefix.length) || "tool"
			const candidate = `${prefix}${base}`
			if (!reserved.has(candidate) && !taken.has(candidate)) return candidate
		}
	}
	async function discoverOnce(): Promise<void> {
		if (!context) return
		const tools = await within(
			Promise.resolve().then(() => context.getTools()),
			DISCOVERY_TIMEOUT_MS,
		)
		if (disposed || !active) return
		const origin = typeof location !== "undefined" ? location.origin : undefined
		const taken = new Set<string>()
		const definitions: ToolSet = {}
		const originals = new Map<
			string,
			{ displayName: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> }
		>()
		let skipped = 0
		for (const siteTool of Array.isArray(tools) ? tools : []) {
			if (Object.keys(definitions).length >= WEBMCP_TOOL_LIMIT) break
			if (typeof siteTool?.name !== "string" || !siteTool.name || siteTool.annotations?.debugging) {
				skipped++
				continue
			}
			if (origin && siteTool.origin && siteTool.origin !== origin) {
				skipped++
				continue
			}
			const inputSchema = isRecord(siteTool.inputSchema) ? siteTool.inputSchema : { type: "object", properties: {} }
			let inputZod: z.ZodType
			try {
				inputZod = z.fromJSONSchema(inputSchema)
			} catch {
				skipped++
				continue
			}
			let outputZod: z.ZodType | undefined
			if (isRecord(siteTool.outputSchema)) {
				try {
					outputZod = z.fromJSONSchema(siteTool.outputSchema)
				} catch {
					outputZod = undefined
				}
			}
			const declared = isRecord(inputSchema.properties) ? Object.keys(inputSchema.properties) : undefined
			const name = uniqueName(siteTool.name, taken)
			taken.add(name)
			const base = siteTool.description?.trim() ? siteTool.description : (siteTool.title ?? siteTool.name)
			const description = Array.from(`${siteTool.name}: ${base}`).slice(0, DESCRIPTION_CHARACTERS).join("")
			definitions[name] = tool({
				description,
				inputSchema: inputZod,
				...(outputZod && { outputSchema: outputZod }),
				execute: async (args: unknown, { abortSignal }: { abortSignal?: AbortSignal }) => {
					const record = isRecord(args) ? args : {}
					const payload = declared
						? Object.fromEntries(declared.filter((key) => key in record).map((key) => [key, record[key]]))
						: record
					const result = await context.executeTool(siteTool, payload, { signal: abortSignal })
					return parseResult(result)
				},
			})
			originals.set(name, {
				displayName: Array.from(siteTool.name).slice(0, DISPLAY_NAME_CHARACTERS).join(""),
				inputSchema,
				...(isRecord(siteTool.outputSchema) && { outputSchema: siteTool.outputSchema }),
			})
		}
		if (skipped) console.warn(`TalqoSDK: ignored ${skipped} unsupported WebMCP tool(s)`)
		const registry = captureClientTools(definitions, WEBMCP_TOOL_LIMIT)
		const manifest: WebMcpToolManifest = (await registry.manifest()).map((definition) => {
			const original = originals.get(definition.name)
			if (!original) return definition
			return Object.assign(definition, {
				displayName: original.displayName,
				inputSchema: original.inputSchema,
				...(original.outputSchema && { outputSchema: original.outputSchema }),
			})
		})
		while (manifest.length && encoder.encode(JSON.stringify(manifest)).length > MANIFEST_BYTES) manifest.pop()
		discovered = true
		if (JSON.stringify(manifest) === JSON.stringify(snapshot.manifest)) return
		snapshot = { manifest, registry, previous: { manifest: snapshot.manifest, registry: snapshot.registry } }
		for (const listener of listeners) listener(manifest)
	}
	function refresh(): Promise<void> {
		if (!active || disposed || !context) return Promise.resolve()
		if (refreshPromise) {
			dirty = true
			return refreshPromise
		}
		refreshPromise = (async () => {
			do {
				dirty = false
				try {
					await discoverOnce()
				} catch {
					console.warn("TalqoSDK: WebMCP tool discovery failed")
				}
			} while (dirty)
		})().finally(() => {
			refreshPromise = undefined
		})
		return refreshPromise
	}
	async function flush(): Promise<void> {
		const pending = refreshPromise
		if (!pending) return
		await pending.catch(() => undefined)
		await flush()
	}
	return {
		get supported() {
			return context !== undefined
		},
		activate() {
			if (!context || disposed || active) return context !== undefined && active
			active = true
			context.addEventListener?.("toolchange", onToolChange)
			void refresh()
			return true
		},
		dispose() {
			disposed = true
			active = false
			dirty = false
			context?.removeEventListener?.("toolchange", onToolChange)
			listeners.clear()
		},
		async manifest() {
			if (!active || !context) return []
			if (!discovered) await refresh()
			return snapshot.manifest
		},
		has(toolName) {
			return [snapshot, snapshot.previous].some((current) =>
				current?.manifest.some((definition) => definition.name === toolName),
			)
		},
		async execute(request, signal) {
			// A call dispatched before a replacement runs against its advertised registration, never the new one.
			for (const current of [snapshot, snapshot.previous]) {
				if (!current) continue
				if (current.manifest.some((definition) => definition.name === request.toolName))
					return current.registry.execute(request, signal)
			}
			throw new Error("Unknown client tool")
		},
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		flush,
	}
}
