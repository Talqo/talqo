import { expect } from "@playwright/test"

import { test } from "./application"
import { web, widget } from "./i18n"
import { ADMIN, openDashboard } from "./log-in"

test("operator tests an agent in the embed's own chat, and the chat stays out of Conversations", async ({
	page,
	agent,
	application,
	adminRequest,
}) => {
	const providerControl = `${application.providerOrigin}/control`
	await expect(await adminRequest.post(`${providerControl}/reset`)).toBeOK()
	try {
		await openDashboard(page, ADMIN, `/dashboard/agent/${agent.id}`)
		await page.getByRole("button", { name: web("testChat.open") }).click()
		const dialog = page.getByRole("dialog")
		const message = dialog.getByRole("textbox", { name: widget("messageLabel") })

		await message.fill("Give me the first answer")
		await message.press("Enter")
		await expect(dialog.getByText("First", { exact: true })).toBeVisible()

		// Closing the chat and switching tabs keeps the reply streaming, like closing the widget on a site.
		await dialog.getByRole("button", { name: widget("closeChat") }).click()
		await page.getByRole("tab", { name: web("agentConfig.tabMcp") }).click()
		await expect(await adminRequest.post(`${providerControl}/release`)).toBeOK()
		await page.getByRole("button", { name: widget("openChat") }).click()
		await expect(dialog.getByText("First streamed answer.", { exact: true })).toBeVisible()

		const conversations = await adminRequest.get("/api/conversations", { params: { agentId: agent.id } })
		await expect(conversations).toBeOK()
		expect(await conversations.json()).toMatchObject({ total: 0 })
	} finally {
		await expect(await adminRequest.post(`${providerControl}/reset`)).toBeOK()
	}
})
