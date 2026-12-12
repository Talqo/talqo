import { expect, type Locator, type Page } from "@playwright/test"

import { test as applicationTest } from "./application"
import { widget } from "./i18n"
import { WIDGET_APPEARANCE } from "./widget-appearance"

/** Hold the lazy chat bundle until the returned release is called, so a test can act before the chat mounts. */
export async function holdWidgetChatBundle(page: Page, shouldHold: () => boolean = () => true): Promise<() => void> {
	const gate = Promise.withResolvers<void>()
	await page.route("**/widget-chat.js", async (route) => {
		if (shouldHold()) await gate.promise
		await route.continue()
	})
	return gate.resolve
}

export const test = applicationTest.extend<{
	chatEmbed: { agentId: string; agentName: string; embedId: string; widgetUrl: string; providerControlOrigin: string }
	widgetChat: { dialog: Locator; messageInput: Locator; send(text: string): Promise<void> }
}>({
	widgetChat: async ({ page, chatEmbed }, use) => {
		await page.goto(chatEmbed.widgetUrl)
		await page.getByRole("button", { name: widget("openChat") }).click()
		const dialog = page.getByRole("dialog")
		const messageInput = dialog.getByRole("textbox", { name: widget("messageLabel") })
		await expect(messageInput).toBeVisible()
		await use({
			dialog,
			messageInput,
			send: async (text) => {
				await messageInput.fill(text)
				await dialog.getByRole("button", { name: widget("send") }).click()
			},
		})
	},
	chatEmbed: async ({ adminRequest: request, application }, use) => {
		const agentName = `Chat ${crypto.randomUUID()}`
		const systemPrompt = "You are the support assistant on our company website."
		const providerControlOrigin = `${application.providerOrigin}/control`
		await expect(await request.post(`${providerControlOrigin}/reset`)).toBeOK()
		const agentResponse = await request.post("/api/agents", {
			data: {
				name: agentName,
				systemPrompt,
				wordBlacklist: ["Intercom", "Zendesk"],
			},
		})
		await expect(agentResponse).toBeOK()
		const createdAgent: unknown = await agentResponse.json()
		if (
			!createdAgent ||
			typeof createdAgent !== "object" ||
			!("agent" in createdAgent) ||
			!createdAgent.agent ||
			typeof createdAgent.agent !== "object" ||
			!("id" in createdAgent.agent) ||
			typeof createdAgent.agent.id !== "string"
		)
			throw new Error("Agent response is missing its id")
		const agentId = createdAgent.agent.id
		let embedId: string | undefined
		try {
			const embedResponse = await request.post("/api/embeds", {
				data: { agentId, name: "Chat test", appearance: WIDGET_APPEARANCE },
			})
			await expect(embedResponse).toBeOK()
			const createdEmbed: unknown = await embedResponse.json()
			if (
				!createdEmbed ||
				typeof createdEmbed !== "object" ||
				!("embed" in createdEmbed) ||
				!createdEmbed.embed ||
				typeof createdEmbed.embed !== "object" ||
				!("id" in createdEmbed.embed) ||
				typeof createdEmbed.embed.id !== "string" ||
				!("embedToken" in createdEmbed.embed) ||
				typeof createdEmbed.embed.embedToken !== "string"
			)
				throw new Error("Embed response is missing its id or token")
			embedId = createdEmbed.embed.id
			const widgetUrl = new URL("/", application.widgetHostOrigin)
			widgetUrl.searchParams.set("token", createdEmbed.embed.embedToken)
			widgetUrl.searchParams.set("api", application.origin)
			await use({ agentId, agentName, embedId, widgetUrl: widgetUrl.href, providerControlOrigin })
		} finally {
			await expect(await request.post(`${providerControlOrigin}/reset`)).toBeOK()
			if (embedId) await expect(await request.delete(`/api/embeds/${embedId}`)).toBeOK()
			await expect(await request.delete(`/api/agents/${agentId}`)).toBeOK()
		}
	},
})
