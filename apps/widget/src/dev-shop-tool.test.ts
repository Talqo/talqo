import { afterEach, describe, expect, test } from "bun:test"

import { registerFindProductTool } from "./dev-shop-tool"

await import("./test-setup")

type RegisteredTool = {
	name: string
	description: string
	inputSchema: Record<string, unknown>
	execute(input: Record<string, unknown>): Promise<string>
}

function setModelContext(value: unknown): void {
	Object.defineProperty(document, "modelContext", { configurable: true, value })
}

afterEach(() => {
	setModelContext(undefined)
	document.body.innerHTML = ""
})

describe("registerFindProductTool", () => {
	test("does nothing without a usable model context", async () => {
		for (const value of [undefined, null, {}, { registerTool: "nope" }]) {
			setModelContext(value)
			expect(() => registerFindProductTool()).not.toThrow()
		}
		setModelContext({ registerTool: () => undefined })
		registerFindProductTool()
		await Bun.sleep(0)
	})

	test("registers find_product and searches the catalog", async () => {
		document.body.innerHTML = `<div id="shop-page">
			<article data-product="everyday t-shirt"><h2>Everyday T-shirt</h2></article>
			<article data-product="canvas bag"><h2>Canvas bag</h2><button disabled>Unavailable</button></article>
			<article data-product="mystery"></article>
		</div>`
		let registered: RegisteredTool | undefined
		setModelContext({
			registerTool: async (tool: RegisteredTool) => {
				registered = tool
			},
		})
		registerFindProductTool()
		await Bun.sleep(0)
		expect(registered?.name).toBe("find_product")
		if (!registered) throw new Error("Tool was not registered")
		await expect(registered.execute({ query: "everyday" })).resolves.toBe(
			`{"query":"everyday","products":[{"name":"Everyday T-shirt","available":true}]}`,
		)
		await expect(registered.execute({ query: "canvas" })).resolves.toBe(
			`{"query":"canvas","products":[{"name":"Canvas bag","available":false}]}`,
		)
		await expect(registered.execute({})).resolves.toBe(
			`{"query":"","products":[{"name":"Everyday T-shirt","available":true},{"name":"Canvas bag","available":false},{"name":"","available":true}]}`,
		)
	})
})
