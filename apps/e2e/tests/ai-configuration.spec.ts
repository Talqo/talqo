import { expect } from "@playwright/test"

import { test } from "./application"
import { web } from "./i18n"

test.afterEach(async ({ adminRequest: request }) => {
	const current = (await (await request.get("/api/ai-provider-configuration")).json()) as { revision: number }
	const { connections } = (await (await request.get("/api/ai-provider-connections")).json()) as {
		connections: Array<{ id: string; name: string; revision: number }>
	}
	const seed = connections.find(({ name }) => name === "Production")
	if (!seed) throw new Error("Seed connection missing")
	await expect(
		await request.put("/api/ai-provider-configuration", {
			data: {
				expectedRevision: current.revision,
				text: { connectionId: seed.id, modelId: "chat-model", reasoningEffort: null },
				embedding: { connectionId: seed.id, modelId: "embedding-model", reasoningEffort: null },
				smallText: null,
			},
		}),
	).toBeOK()
	for (const connection of connections.filter(({ name }) => name === "Browser provider")) {
		await expect(
			await request.delete(`/api/ai-provider-connections/${connection.id}`, {
				data: { expectedRevision: connection.revision },
			}),
		).toBeOK()
	}
})

test("operator saves providers independently and model selections together", async ({
	adminPage: page,
	application,
}) => {
	await page.goto("/dashboard/ai-configuration")
	const text = page
		.locator("section")
		.filter({ has: page.getByRole("heading", { name: web("aiConfiguration.textTitle"), exact: true }) })
	const embedding = page
		.locator("section")
		.filter({ has: page.getByRole("heading", { name: web("aiConfiguration.embeddingTitle"), exact: true }) })
	const small = page
		.locator("section")
		.filter({ has: page.getByRole("heading", { name: web("aiConfiguration.smallTextTitle"), exact: true }) })
	await text.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true }).fill("chat-model-next")
	await page.keyboard.press("Tab")
	await page.getByRole("button", { name: web("aiConfiguration.testAndSave"), exact: true }).click()
	await expect(text.getByText(web("aiConfiguration.testSuccess"), { exact: true })).toBeVisible()
	await expect(embedding.getByText(web("aiConfiguration.testSuccess"), { exact: true })).toBeVisible()
	await expect(page.getByText(web("aiConfiguration.saved"), { exact: true })).toBeVisible()
	await page.getByRole("button", { name: web("aiConfiguration.addProvider"), exact: true }).click()
	const dialog = page.getByRole("dialog", { name: web("aiConfiguration.addProvider"), exact: true })
	await dialog.getByLabel(web("aiConfiguration.connectionName")).fill("Browser provider")
	await dialog.getByLabel(web("aiConfiguration.fields.provider")).click()
	await page.getByRole("option", { name: web("aiConfiguration.providers.openaiCompatible"), exact: true }).click()
	await dialog.getByLabel(web("aiConfiguration.fields.baseURL")).fill(`${application.providerOrigin}/v1`)
	await dialog.getByLabel(web("aiConfiguration.fields.apiKey")).fill("e2e-key")
	await dialog.getByRole("button", { name: web("aiConfiguration.save"), exact: true }).click()
	await expect(dialog).toBeHidden()
	await expect(text.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveValue(
		"chat-model-next",
	)
	await text.getByRole("textbox", { name: web("aiConfiguration.reasoning"), exact: true }).fill("custom-effort")
	await page.keyboard.press("Tab")
	await small.getByRole("button", { name: web("aiConfiguration.chooseDifferentModel"), exact: true }).click()
	await small.getByRole("combobox", { name: web("aiConfiguration.fields.provider"), exact: true }).click()
	await page.getByRole("option", { name: "Browser provider", exact: true }).click()
	await small.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true }).fill("small-manual-model")
	await page.keyboard.press("Tab")
	await page.getByRole("button", { name: web("aiConfiguration.testAndSave"), exact: true }).click()
	await expect(page.getByText(web("aiConfiguration.saved"), { exact: true })).toBeVisible()
	await page.reload()
	await expect(text.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveValue(
		"chat-model-next",
	)
	await expect(text.getByRole("textbox", { name: web("aiConfiguration.reasoning"), exact: true })).toHaveValue(
		"custom-effort",
	)
	await expect(small.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveValue(
		"small-manual-model",
	)
	await small.getByRole("button", { name: web("aiConfiguration.useTextModel"), exact: true }).click()
	await page.getByRole("button", { name: web("aiConfiguration.testAndSave"), exact: true }).click()
	await expect(page.getByText(web("aiConfiguration.saved"), { exact: true })).toBeVisible()
	await page.reload()
	await expect(small).toContainText(web("aiConfiguration.sameAsText"))
	await expect(small.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveCount(0)
	await expect(small).toContainText("custom-effort")
})

test("the configuration page renders connections with an unfamiliar provider", async ({
	adminPage: page,
	adminRequest: request,
}) => {
	const response = await request.get("/api/ai-provider-connections")
	await expect(response).toBeOK()
	const data = (await response.json()) as { connections: Array<{ providerId: string }> }
	for (const connection of data.connections) connection.providerId = "future-provider"
	await page.route("**/api/ai-provider-connections", async (route) => {
		await route.fulfill({ contentType: "application/json", body: JSON.stringify(data) })
	})
	await page.goto("/dashboard/ai-configuration")
	await expect(page.getByText("Production", { exact: true }).first()).toBeVisible()
	await expect(page.getByRole("button", { name: web("aiConfiguration.addProvider"), exact: true })).toBeVisible()
})

test("embedding changes require confirmation and persist after reload", async ({ adminPage: page }) => {
	await page.goto("/dashboard/ai-configuration")
	const embedding = page
		.locator("section")
		.filter({ has: page.getByRole("heading", { name: web("aiConfiguration.embeddingTitle"), exact: true }) })
	await embedding
		.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })
		.fill("embedding-model-next")
	await page.keyboard.press("Tab")
	await page.getByRole("button", { name: web("aiConfiguration.testAndSave"), exact: true }).click()
	const confirmation = page.getByRole("dialog", { name: web("aiConfiguration.reembedTitle") })
	await expect(confirmation).toContainText(web("aiConfiguration.reembedWarning"))
	await confirmation.getByRole("button", { name: web("common.cancel") }).click()
	await expect(embedding.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveValue(
		"embedding-model-next",
	)
	await page.getByRole("button", { name: web("aiConfiguration.testAndSave"), exact: true }).click()
	await confirmation.getByRole("button", { name: web("aiConfiguration.reembedConfirm") }).click()
	await expect(confirmation).toBeHidden()
	await page.reload()
	await expect(embedding.getByRole("combobox", { name: web("aiConfiguration.model"), exact: true })).toHaveValue(
		"embedding-model-next",
	)
})
