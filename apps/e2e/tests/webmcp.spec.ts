import { expect } from "@playwright/test"

import { test } from "./chat-embed"
import { widget } from "./i18n"

type WebMcpContext = {
	registerTool(tool: {
		name: string
		description: string
		inputSchema: Record<string, unknown>
		execute(input: Record<string, unknown>): Promise<string>
	}): Promise<unknown>
	getTools(): Promise<Array<{ name: string }>>
}

test("runs a same-origin WebMCP tool registered by the host page", async ({ page, chatEmbed }) => {
	await page.goto(chatEmbed.widgetUrl)
	const registered = await page.evaluate(async () => {
		const context = (document as unknown as { modelContext?: WebMcpContext }).modelContext
		if (!context) return false
		const calls: Array<Record<string, unknown>> = []
		;(window as unknown as { webmcpCalls: Array<Record<string, unknown>> }).webmcpCalls = calls
		await context.registerTool({
			name: "find_product",
			description: "Find a product in the catalog by name",
			inputSchema: {
				type: "object",
				properties: { query: { type: "string" } },
				required: ["query"],
				additionalProperties: false,
			},
			execute: async (input) => {
				calls.push(input)
				return JSON.stringify({ sku: "RED-SHOE-001", name: "Red Shoe" })
			},
		})
		return (await context.getTools()).some((tool) => tool.name === "find_product")
	})
	expect(registered).toBe(true)
	await page.getByRole("button", { name: widget("openChat") }).click()
	const dialog = page.getByRole("dialog")
	const input = dialog.getByRole("textbox", { name: widget("messageLabel") })
	await input.fill("Find the red shoes")
	await dialog.getByRole("button", { name: widget("send") }).click()
	await expect(dialog.getByText("Found the red shoe (RED-SHOE-001).", { exact: true })).toBeVisible()
	await expect(dialog.getByRole("status").filter({ hasText: widget("websiteTool") })).toContainText(
		widget("toolCompleted"),
	)
	expect(await page.evaluate(() => (window as unknown as { webmcpCalls: unknown }).webmcpCalls)).toEqual([
		{ query: "red shoes" },
	])
})
