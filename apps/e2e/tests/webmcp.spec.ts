import { expect } from "@playwright/test"

import { test } from "./chat-embed"
import { widget } from "./i18n"

type WebMcpContext = {
	getTools(): Promise<Array<{ name: string }>>
}

test("runs a same-origin WebMCP tool registered by the host page", async ({ page, chatEmbed }) => {
	const shopUrl = new URL(chatEmbed.widgetUrl)
	shopUrl.searchParams.set("shop", "catalog")
	await page.goto(shopUrl.href)
	await expect
		.poll(async () =>
			page.evaluate(async () => {
				const context = (document as unknown as { modelContext?: WebMcpContext }).modelContext
				return context ? (await context.getTools()).some((tool) => tool.name === "find_product") : false
			}),
		)
		.toBe(true)
	await page.getByRole("button", { name: widget("openChat") }).click()
	const dialog = page.getByRole("dialog")
	const input = dialog.getByRole("textbox", { name: widget("messageLabel") })
	await input.fill("Find the everyday T-shirt")
	await dialog.getByRole("button", { name: widget("send") }).click()
	await expect(dialog.getByText("Found the Everyday T-shirt.", { exact: true })).toBeVisible()
	await expect(dialog.getByRole("status").filter({ hasText: widget("websiteTool") })).toContainText(
		widget("toolCompleted"),
	)
})
