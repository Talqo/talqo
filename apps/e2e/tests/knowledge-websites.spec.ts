import { type APIRequestContext, expect, type Page } from "@playwright/test"
import assert from "node:assert/strict"

import { test } from "./application"
import { pinLanguage, web, widget } from "./i18n"
import { createInvitedMember } from "./invited-member"
import { ADMIN, openDashboard } from "./log-in"
import { WIDGET_APPEARANCE } from "./widget-appearance"

function websiteRow(page: Page, url: string) {
	return page.getByRole("listitem").filter({ has: page.getByRole("link", { name: url, exact: true }) })
}

async function sitemapHits(providerOrigin: string): Promise<number> {
	const response = await fetch(`${providerOrigin}/control/sitemap-hits`)
	return ((await response.json()) as { hits: number }).hits
}

async function websiteStatus(request: APIRequestContext, agentId: string, url: string): Promise<string | undefined> {
	const response = await request.get(`/api/agents/${agentId}/websites`)
	if (!response.ok()) return undefined
	const { websites } = (await response.json()) as { websites: Array<{ url: string; embeddingStatus: string }> }
	return websites.find((website) => website.url === url)?.embeddingStatus
}

async function addWebsite(page: Page, agentId: string, startUrl: string): Promise<void> {
	await page.getByLabel(web("agentWebsites.urlLabel")).fill(startUrl)
	const added = page.waitForResponse(
		(response) =>
			response.request().method() === "POST" && new URL(response.url()).pathname === `/api/agents/${agentId}/websites`,
	)
	await page.getByRole("button", { name: web("agentWebsites.addAction") }).click()
	expect((await added).status()).toBe(201)
}

test("manager crawls a sitemap for grounded answers and can refresh and delete it", async ({
	page,
	agent,
	application,
	adminRequest,
}) => {
	const startUrl = `${application.providerOrigin}/knowledge/sitemap.xml`
	await openDashboard(page, ADMIN, `/dashboard/agent/${agent.id}?tab=context`)
	await addWebsite(page, agent.id, startUrl)
	const row = websiteRow(page, startUrl)
	await expect(row.getByText(web("agentWebsites.status.ready"), { exact: true })).toBeVisible({ timeout: 20_000 })
	const source = page.getByRole("link", { name: startUrl, exact: true })
	await expect(source).toBeVisible()

	const embedResponse = await adminRequest.post("/api/embeds", {
		data: { name: "Website knowledge preview", agentId: agent.id, appearance: WIDGET_APPEARANCE },
	})
	await expect(embedResponse).toBeOK()
	const { embed } = (await embedResponse.json()) as { embed: { embedToken: string } }
	const widgetUrl = new URL("/", application.widgetHostOrigin)
	widgetUrl.searchParams.set("token", embed.embedToken)
	widgetUrl.searchParams.set("api", application.origin)
	await page.goto(widgetUrl.href)
	await page.getByRole("button", { name: widget("openChat") }).click()
	const dialog = page.getByRole("dialog")
	await expect(dialog).toBeVisible()
	await dialog.getByRole("textbox", { name: widget("messageLabel") }).fill("What is the verification hatch code?")
	await dialog.getByRole("button", { name: widget("send") }).click()
	await expect(dialog).toContainText("The verification hatch code is LANTERN-7429.", { timeout: 20_000 })
	await expect(dialog).not.toContainText("The website answer is missing.")

	await page.goto(`/dashboard/agent/${agent.id}?tab=context`)
	await expect(row.getByText(web("agentWebsites.status.ready"), { exact: true })).toBeVisible()
	const hitsBeforeRefresh = await sitemapHits(application.providerOrigin)
	const refreshed = page.waitForResponse(
		(response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/refresh"),
	)
	await page.getByRole("button", { name: web("agentWebsites.refresh", { url: startUrl }) }).click()
	expect((await refreshed).status()).toBe(204)
	// The DOM can still show the pre-refresh Ready; require a new crawl and server-side Ready.
	await expect
		.poll(async () => sitemapHits(application.providerOrigin), { timeout: 20_000 })
		.toBeGreaterThan(hitsBeforeRefresh)
	await expect.poll(async () => websiteStatus(adminRequest, agent.id, startUrl), { timeout: 20_000 }).toBe("ready")
	await expect(row.getByText(web("agentWebsites.status.ready"), { exact: true })).toBeVisible({ timeout: 20_000 })

	await page.getByRole("button", { name: web("agentWebsites.delete", { url: startUrl }) }).click()
	const confirmation = page.getByRole("alertdialog")
	await expect(confirmation).toContainText(web("agentWebsites.deletePrompt"))
	await expect(confirmation).toContainText(startUrl)
	await confirmation.getByRole("button", { name: web("agentWebsites.deleteConfirm") }).click()
	await expect(confirmation).toHaveCount(0)
	await expect(row).toHaveCount(0)
})

test("duplicate website keeps the address editable and shows a consistent error", async ({
	page,
	agent,
	application,
}, testInfo) => {
	const startUrl = `${application.providerOrigin}/knowledge/sitemap.xml`
	await page.setViewportSize({ width: 1440, height: 1000 })
	await openDashboard(page, ADMIN, `/dashboard/agent/${agent.id}?tab=context`)
	const input = page.getByLabel(web("agentWebsites.urlLabel"))
	await addWebsite(page, agent.id, startUrl)
	await expect(websiteRow(page, startUrl)).toBeVisible()

	await input.fill(startUrl)
	const duplicate = page.waitForResponse(
		(response) =>
			response.request().method() === "POST" && new URL(response.url()).pathname === `/api/agents/${agent.id}/websites`,
	)
	await page.getByRole("button", { name: web("agentWebsites.addAction") }).click()
	expect((await duplicate).status()).toBe(409)
	const alert = page.locator("#agent-website-url-error")
	await expect(alert).toHaveText(web("problems.agent-website-duplicate"))
	await expect(alert).toBeVisible()
	await expect(input).toBeEditable()
	await expect(input).toHaveValue(startUrl)
	await expect(input).toHaveAttribute("aria-invalid", "true")
	await expect(input).toHaveAttribute("aria-describedby", "agent-website-url-error")
	const bounds = await input.boundingBox()
	assert(bounds, "Duplicate website input has no layout bounds")
	expect(bounds.width).toBeGreaterThan(300)
	await page.screenshot({ path: testInfo.outputPath("duplicate-website.png"), fullPage: true })
})

test("read-only operator can open a ready website without management controls", async ({
	browser,
	agent,
	application,
	adminRequest,
}) => {
	const startUrl = `${application.providerOrigin}/knowledge/sitemap.xml`
	const account = { username: crypto.randomUUID().replaceAll("-", ""), password: "website-reader-password" }
	await createInvitedMember(adminRequest, account)
	await expect(await adminRequest.post("/api/auth/login", { data: ADMIN })).toBeOK()
	const usersResponse = await adminRequest.get("/api/users")
	await expect(usersResponse).toBeOK()
	const { users } = (await usersResponse.json()) as { users: Array<{ id: string; username: string }> }
	const user = users.find(({ username }) => username === account.username)
	assert(user, "Invited website reader is missing")
	const roleResponse = await adminRequest.post("/api/roles", {
		data: { name: `Website readers ${crypto.randomUUID()}`, permissions: [] },
	})
	await expect(roleResponse).toBeOK()
	const { role } = (await roleResponse.json()) as { role: { id: string } }
	const readerContext = await browser.newContext({ baseURL: application.origin })
	await pinLanguage(readerContext)
	try {
		await expect(
			await adminRequest.put(`/api/roles/${role.id}/agents/${agent.id}`, {
				data: { permissions: ["agents:read"] },
			}),
		).toBeOK()
		await expect(await adminRequest.put(`/api/users/${user.id}/roles`, { data: { roleIds: [role.id] } })).toBeOK()
		const added = await adminRequest.post(`/api/agents/${agent.id}/websites`, { data: { url: startUrl } })
		expect(added.status()).toBe(201)
		const reader = await readerContext.newPage()
		await openDashboard(reader, account, `/dashboard/agent/${agent.id}?tab=context`)

		await expect(reader.getByRole("link", { name: startUrl, exact: true })).toBeVisible()
		await expect(
			websiteRow(reader, startUrl).getByText(web("agentWebsites.status.ready"), { exact: true }),
		).toBeVisible({
			timeout: 20_000,
		})
		await expect(reader.getByLabel(web("agentWebsites.urlLabel"))).toHaveCount(0)
		await expect(reader.getByRole("button", { name: web("agentWebsites.addAction") })).toHaveCount(0)
		await expect(reader.getByRole("button", { name: web("agentWebsites.refresh", { url: startUrl }) })).toHaveCount(0)
		await expect(reader.getByRole("button", { name: web("agentWebsites.delete", { url: startUrl }) })).toHaveCount(0)
	} finally {
		await readerContext.close()
		await expect(await adminRequest.delete(`/api/users/${user.id}`)).toBeOK()
		await expect(await adminRequest.delete(`/api/roles/${role.id}`)).toBeOK()
	}
})
