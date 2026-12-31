import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"

import { createWebMcpTools } from "./webmcp.ts"

type FakeTool = {
	name: string
	description?: string
	inputSchema?: Record<string, unknown>
	outputSchema?: Record<string, unknown>
	origin?: string
	annotations?: { debugging?: boolean }
}

function fakeModelContext(initial: Array<FakeTool>) {
	let tools = initial
	const listeners = new Set<() => void>()
	const executed: Array<{ tool: FakeTool; input: Record<string, unknown> }> = []
	const context = {
		getTools: async () => tools,
		executeTool: async (tool: FakeTool, input: Record<string, unknown>) => {
			executed.push({ tool, input })
			return JSON.stringify({ echoed: input })
		},
		addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
	}
	return {
		context,
		executed,
		setTools(next: Array<FakeTool>) {
			tools = next
			for (const listener of listeners) listener()
		},
	}
}

function install(context: unknown) {
	Object.defineProperty(document, "modelContext", { configurable: true, value: context })
}

beforeAll(() => {
	GlobalRegistrator.register({ url: "http://localhost/shop" })
	spyOn(console, "warn").mockImplementation(() => undefined)
})

afterAll(() => {
	void GlobalRegistrator.unregister()
})

const request = (toolName: string, input: unknown) => ({
	version: 1 as const,
	type: "tool-call" as const,
	toolCallId: "call-1",
	toolName,
	input,
	messages: [{ role: "user" as const, content: "go" }],
})

describe("WebMCP adapter", () => {
	test("advertises site tools under unique names and executes only declared arguments", async () => {
		const fake = fakeModelContext([
			{
				name: "search_products",
				description: "Search the catalog",
				inputSchema: {
					type: "object",
					properties: { query: { type: "string" }, limit: { type: "number" } },
					required: ["query"],
				},
				outputSchema: { type: "object", properties: { echoed: { type: "object" } } },
				origin: "http://localhost",
			},
			{
				name: "search_products",
				description: "Search from a same-origin frame",
				inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
				origin: "http://localhost",
			},
			{ name: "debug_tool", annotations: { debugging: true }, origin: "http://localhost" },
			{ name: "foreign", origin: "https://elsewhere.example" },
			{ name: "originless", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
		])
		install(fake.context)
		const webMcp = createWebMcpTools()
		try {
			expect(webMcp.supported).toBe(true)
			expect(webMcp.activate()).toBe(true)
			const manifest = await webMcp.manifest()
			expect(manifest).toHaveLength(3)
			expect(manifest.map((definition) => definition.displayName)).toEqual([
				"search_products",
				"search_products",
				"originless",
			])
			expect(new Set(manifest.map((definition) => definition.name)).size).toBe(3)
			expect(manifest[0]?.description).toContain("Search the catalog")
			const first = manifest[0]
			if (!first) throw new Error("Missing manifest entry")
			const output = await webMcp.execute(
				request(first.name, { query: "tea", limit: 2, undeclared: "x" }),
				new AbortController().signal,
			)
			expect(output).toEqual({ echoed: { query: "tea", limit: 2 } })
			expect(fake.executed.map((entry) => ({ name: entry.tool.name, input: entry.input }))).toEqual([
				{ name: "search_products", input: { query: "tea", limit: 2 } },
			])
			await expect(webMcp.execute(request(first.name, { limit: 2 }), new AbortController().signal)).rejects.toThrow(
				"Invalid tool value",
			)
			expect(fake.executed).toHaveLength(1)
		} finally {
			webMcp.dispose()
		}
	})

	test("replacement retires old handles and notifies subscribers", async () => {
		const fake = fakeModelContext([
			{
				name: "cart_summary",
				description: "Summarize the cart",
				inputSchema: { type: "object", properties: {} },
				origin: "http://localhost",
			},
		])
		install(fake.context)
		const webMcp = createWebMcpTools()
		try {
			webMcp.activate()
			const first = await webMcp.manifest()
			const seen: Array<Array<string>> = []
			const unsubscribe = webMcp.subscribe((manifest) => seen.push(manifest.map((definition) => definition.name)))
			fake.setTools([
				{
					name: "checkout",
					description: "Check out",
					inputSchema: { type: "object", properties: { address: { type: "string" } }, required: ["address"] },
					origin: "http://localhost",
				},
			])
			await webMcp.flush()
			const second = await webMcp.manifest()
			expect(second.map((definition) => definition.displayName)).toEqual(["checkout"])
			expect(seen).toEqual([second.map((definition) => definition.name)])
			const retired = first[0]?.name
			if (!retired) throw new Error("Missing first manifest")
			// A call dispatched before the replacement still runs its advertised registration, not the new one.
			await webMcp.execute(request(retired, {}), new AbortController().signal)
			expect(fake.executed.map((entry) => entry.tool.name)).toEqual(["cart_summary"])
			fake.setTools([])
			await webMcp.flush()
			await expect(webMcp.execute(request(retired, {}), new AbortController().signal)).rejects.toThrow(
				"Unknown client tool",
			)
			unsubscribe()
		} finally {
			webMcp.dispose()
		}
	})

	test("trims an oversized manifest instead of dropping every tool", async () => {
		const fake = fakeModelContext(
			Array.from({ length: 32 }, (_unused, index) => ({
				name: `tool_${index}`,
				description: "Oversized schema",
				inputSchema: {
					type: "object",
					properties: { query: { type: "string", description: "x".repeat(6000) } },
				},
				origin: "http://localhost",
			})),
		)
		install(fake.context)
		const webMcp = createWebMcpTools()
		try {
			webMcp.activate()
			const manifest = await webMcp.manifest()
			expect(manifest.length).toBeGreaterThan(0)
			expect(manifest.length).toBeLessThan(32)
			expect(new TextEncoder().encode(JSON.stringify(manifest)).length).toBeLessThanOrEqual(131_072)
			const first = manifest[0]
			if (!first) throw new Error("Missing manifest entry")
			await expect(
				webMcp.execute(request(first.name, { query: "tea" }), new AbortController().signal),
			).resolves.toEqual({
				echoed: { query: "tea" },
			})
		} finally {
			webMcp.dispose()
		}
	})

	test("skips unsupported schemas and reports discovery failure as an empty list", async () => {
		const warn = spyOn(console, "warn").mockImplementation(() => undefined)
		const fake = fakeModelContext([
			{
				name: "broken",
				description: "External reference",
				inputSchema: { $ref: "https://example.com/schema.json" },
				origin: "http://localhost",
			},
		])
		install(fake.context)
		const webMcp = createWebMcpTools()
		try {
			webMcp.activate()
			expect(await webMcp.manifest()).toEqual([])
			expect(warn).toHaveBeenCalled()
		} finally {
			webMcp.dispose()
			warn.mockRestore()
		}
		install({
			getTools: async () => {
				throw new Error("blocked")
			},
			executeTool: async () => null,
		})
		const failingTools = createWebMcpTools()
		try {
			expect(failingTools.supported).toBe(true)
			failingTools.activate()
			expect(await failingTools.manifest()).toEqual([])
		} finally {
			failingTools.dispose()
		}
	})
})
