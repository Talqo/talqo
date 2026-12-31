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

type AdaptedTool = {
	name: string
	displayName: string
	inputSchema: Record<string, unknown>
	outputSchema?: Record<string, unknown>
	outputZod?: z.ZodType
	description: string
	declared?: Array<string>
	inputZod: z.ZodType
}

function fromJsonSchema(schema: Record<string, unknown>): z.ZodType | undefined {
	try {
		return z.fromJSONSchema(schema)
	} catch {
		return undefined
	}
}

function hasUsableName(siteTool: WebMcpTool): boolean {
	return typeof siteTool?.name === "string" && siteTool.name !== "" && !siteTool.annotations?.debugging
}

function isSameOriginTool(siteTool: WebMcpTool, origin: string | undefined): boolean {
	// getTools() without fromOrigins only lists same-origin tools, and same-document registrations may omit origin.
	return origin !== undefined && (siteTool.origin === undefined || siteTool.origin === origin)
}

function isEligible(siteTool: WebMcpTool, origin: string | undefined): boolean {
	return hasUsableName(siteTool) && isSameOriginTool(siteTool, origin)
}

function descriptionFor(siteTool: WebMcpTool): string {
	const base = siteTool.description?.trim() ? siteTool.description : (siteTool.title ?? siteTool.name)
	return Array.from(`${siteTool.name}: ${base}`).slice(0, DESCRIPTION_CHARACTERS).join("")
}

function adaptTool(siteTool: WebMcpTool): Omit<AdaptedTool, "name"> | undefined {
	const inputSchema = isRecord(siteTool.inputSchema) ? siteTool.inputSchema : { type: "object", properties: {} }
	const inputZod = fromJsonSchema(inputSchema)
	if (!inputZod) return undefined
	const outputSchema = isRecord(siteTool.outputSchema) ? siteTool.outputSchema : undefined
	return {
		displayName: Array.from(siteTool.name).slice(0, DISPLAY_NAME_CHARACTERS).join(""),
		inputSchema,
		...(outputSchema && { outputSchema }),
		outputZod: outputSchema ? fromJsonSchema(outputSchema) : undefined,
		description: descriptionFor(siteTool),
		declared: isRecord(inputSchema.properties) ? Object.keys(inputSchema.properties) : undefined,
		inputZod,
	}
}

function executePayload(args: unknown, declared: Array<string> | undefined): Record<string, unknown> {
	const record = isRecord(args) ? args : {}
	if (!declared) return record
	return Object.fromEntries(declared.filter((key) => key in record).map((key) => [key, record[key]]))
}

function buildTool(ctx: WebMcpModelContext, siteTool: WebMcpTool, adapted: AdaptedTool): ToolSet[string] {
	return tool({
		description: adapted.description,
		inputSchema: adapted.inputZod,
		...(adapted.outputZod && { outputSchema: adapted.outputZod }),
		execute: async (args: unknown, { abortSignal }: { abortSignal?: AbortSignal }) => {
			const result = await ctx.executeTool(siteTool, executePayload(args, adapted.declared), {
				signal: abortSignal,
			})
			return parseResult(result)
		},
	})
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

async function manifestWithinLimit(definitions: ToolSet) {
	let registry = captureClientTools(definitions, WEBMCP_TOOL_LIMIT)
	for (;;) {
		try {
			return { registry, entries: await registry.manifest() }
		} catch (error) {
			const names = Object.keys(definitions)
			const lastName = names.at(-1)
			if (lastName === undefined || !(error instanceof Error) || !error.message.includes("128 KiB")) throw error
			delete definitions[lastName]
			registry = captureClientTools(definitions, WEBMCP_TOOL_LIMIT)
		}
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
	function collectTools(ctx: WebMcpModelContext, tools: Array<WebMcpTool>, origin: string | undefined) {
		const taken = new Set<string>()
		const definitions: ToolSet = {}
		const originals = new Map<string, AdaptedTool>()
		let skipped = 0
		for (const siteTool of tools) {
			if (Object.keys(definitions).length >= WEBMCP_TOOL_LIMIT) break
			const adapted = adaptSiteTool(siteTool, origin, taken)
			if (!adapted) {
				skipped++
				continue
			}
			definitions[adapted.name] = buildTool(ctx, siteTool, adapted)
			originals.set(adapted.name, adapted)
		}
		return { definitions, originals, skipped }
	}
	function adaptSiteTool(
		siteTool: WebMcpTool,
		origin: string | undefined,
		taken: Set<string>,
	): AdaptedTool | undefined {
		if (!isEligible(siteTool, origin)) return undefined
		const adapted = adaptTool(siteTool)
		if (!adapted) return undefined
		const name = uniqueName(siteTool.name, taken)
		taken.add(name)
		return { ...adapted, name }
	}
	async function publishSnapshot(definitions: ToolSet, originals: Map<string, AdaptedTool>): Promise<void> {
		const { registry, entries } = await manifestWithinLimit(definitions)
		const manifest: WebMcpToolManifest = entries.map((definition) => {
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
	async function discoverOnce(ctx: WebMcpModelContext): Promise<void> {
		const tools = await within(
			Promise.resolve().then(() => ctx.getTools()),
			DISCOVERY_TIMEOUT_MS,
		)
		if (disposed || !active) return
		const origin = typeof location !== "undefined" ? location.origin : undefined
		const { definitions, originals, skipped } = collectTools(ctx, Array.isArray(tools) ? tools : [], origin)
		if (skipped) console.warn(`TalqoSDK: ignored ${skipped} unsupported WebMCP tool(s)`)
		await publishSnapshot(definitions, originals)
	}
	function refresh(): Promise<void> {
		if (!active || disposed || !context) return Promise.resolve()
		const ctx = context
		if (refreshPromise) {
			dirty = true
			return refreshPromise
		}
		refreshPromise = (async () => {
			do {
				dirty = false
				try {
					await discoverOnce(ctx)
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
