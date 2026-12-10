import { expect, type Page } from "@playwright/test"
import assert from "node:assert/strict"

import { test } from "./chat-embed"
import { ANALYSIS_QUESTIONS, analysisChatAnswer, FIRST_ANALYSIS_QUESTION } from "./fixtures/analysis"
import { web, widget } from "./i18n"
import { createInvitedMember } from "./invited-member"
import { ADMIN, openDashboard } from "./log-in"

const REPORT_READY_TIMEOUT_MS = 15_000

test("seeded analysis opens with saved findings and links to the original customer conversations", async ({ page }) => {
	const createRequests: Array<string> = []
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/reports")) createRequests.push(request.url())
	})
	await openDashboard(page, ADMIN, "/dashboard/analysis?agent=11111111-1111-4111-8111-111111111111")
	const findings = page.getByRole("region", { name: web("analysis.findings"), exact: true })
	const questions = page.getByRole("region", { name: web("analysis.questions"), exact: true })
	await expect(findings.getByRole("listitem")).toHaveCount(3)
	await expect(questions.getByRole("listitem")).toHaveCount(3)
	await findings.getByRole("button", { name: /Shipping prices are left unanswered/ }).click()
	await findings.getByRole("link", { name: web("analysis.openConversation") }).click()
	await expect(page).toHaveURL(/\/dashboard\/conversations\//)
	await expect(page.getByRole("heading", { name: "How much does shipping cost?", exact: true })).toBeVisible()
	await expect(page.getByRole("list").getByText("How much does shipping cost?", { exact: true })).toBeVisible()
	expect(createRequests).toHaveLength(0)
})

async function expectRunPlacement(page: Page, mobile = false) {
	const [run, range, history] = await Promise.all([
		page.getByRole("button", { name: web("analysis.run"), exact: true }).boundingBox(),
		page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).boundingBox(),
		page.getByRole("combobox", { name: web("analysis.savedReports") }).boundingBox(),
	])
	if (!run || !range || !history) throw new Error("Missing analysis controls")
	if (mobile) expect(run.y).toBeGreaterThanOrEqual(range.y + range.height)
	else {
		expect(run.x).toBeGreaterThanOrEqual(range.x + range.width)
		expect(run.y).toBeLessThan(range.y + range.height)
	}
	expect(history.y).toBeGreaterThanOrEqual(run.y + run.height)
}

test("operator runs, browses, and revisits a saved analysis without losing source context", async ({
	page,
	chatEmbed,
	agent,
}) => {
	await page.goto(chatEmbed.widgetUrl)
	await page.getByRole("button", { name: widget("openChat") }).click()
	const dialog = page.getByRole("dialog")
	for (const text of [ANALYSIS_QUESTIONS.join(" "), ANALYSIS_QUESTIONS.join(" "), FIRST_ANALYSIS_QUESTION]) {
		await dialog.getByRole("textbox", { name: widget("messageLabel") }).fill(text)
		await dialog.getByRole("button", { name: widget("send") }).click()
		await expect(dialog.getByText(analysisChatAnswer(text), { exact: true })).toBeVisible()
		await dialog.getByRole("button", { name: widget("newChat"), exact: true }).click()
	}
	await openDashboard(page, ADMIN, `/dashboard/analysis?agent=${chatEmbed.agentId}`)
	const agents = page.getByRole("combobox", { name: web("dashboard.agentsLabel"), exact: true })
	await agents.click()
	await page.getByRole("option", { name: agent.name, exact: true }).click()
	await expect.poll(() => new URL(page.url()).searchParams.get("agent")).toBe(agent.id)
	await expect(agents).toContainText(agent.name)
	await expect(page.getByRole("listbox")).toBeHidden()
	await agents.click()
	await expect(page.getByRole("option", { selected: true })).toHaveText(agent.name)
	await page.getByRole("option", { name: chatEmbed.agentName, exact: true }).click()
	await expect.poll(() => new URL(page.url()).searchParams.get("agent")).toBe(chatEmbed.agentId)
	const createRequests: Array<string> = []
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/reports")) createRequests.push(request.url())
	})
	await page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).click()
	await page.getByRole("option", { name: web("dashboard.range7d"), exact: true }).click()
	await expect(page.getByRole("combobox", { name: web("analysis.nextRunPeriod") })).toBeFocused()
	await page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).click()
	await page.getByRole("option", { name: web("dashboard.range30d"), exact: true }).click()
	expect(createRequests).toHaveLength(0)
	await expect(page.getByRole("button", { name: web("analysis.run"), exact: true })).toHaveCount(2)
	await page
		.getByRole("button", { name: web("analysis.run"), exact: true })
		.last()
		.click()
	const questions = page.getByRole("region", { name: web("analysis.questions"), exact: true })
	const first = questions.getByRole("button", {
		name: new RegExp(FIRST_ANALYSIS_QUESTION.replace("?", String.raw`\?`)),
	})
	await expect(first).toContainText(web("analysis.chatCount", { count: 3 }), { timeout: REPORT_READY_TIMEOUT_MS })
	const findings = page.getByRole("region", { name: web("analysis.findings"), exact: true })
	await expect(findings.getByRole("listitem")).toHaveCount(1)
	await expect(findings.getByRole("listitem")).toContainText(web("analysis.chatCount", { count: 3 }))
	await expect(questions.getByRole("listitem")).toHaveCount(5)
	await expectRunPlacement(page)
	expect(createRequests).toHaveLength(1)
	const reportUrl = page.url()
	await page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).click()
	await page.getByRole("option", { name: web("dashboard.range7d"), exact: true }).click()
	await expect.poll(() => new URL(page.url()).searchParams.get("days")).toBe("7")
	expect(new URL(page.url()).searchParams.get("report")).toBe(new URL(reportUrl).searchParams.get("report"))
	await expect(first).toBeVisible()
	await page.reload()
	await expect(first).toBeVisible()
	const weekUrl = page.url()
	await page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).click()
	await page.getByRole("option", { name: web("dashboard.range30d"), exact: true }).click()
	await expect(page).toHaveURL(reportUrl)
	await page.goBack()
	await expect(page).toHaveURL(weekUrl)
	await page.goForward()
	await expect(page).toHaveURL(reportUrl)
	await first.click()
	await questions.getByRole("button", { name: web("analysis.moreExamples") }).click()
	const links = questions.getByRole("link", { name: web("analysis.openConversation") })
	await expect(links).toHaveCount(3)
	const source = links.last()
	await source.click()
	await expect(page).toHaveURL(/\/dashboard\/conversations\//)
	await expect(page.getByRole("button", { name: web("conversations.backToConversations") })).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL(reportUrl)
	await expect(first).toHaveAttribute("aria-expanded", "true")
	await expect(links).toHaveCount(3)
	await expect(source).toBeFocused()
	await questions.getByRole("button", { name: web("conversations.nextPage") }).click()
	await expect(page.getByRole("heading", { name: web("analysis.questions"), exact: true })).toBeFocused()
	await expect(questions.getByRole("listitem")).toHaveCount(5)
	await page.reload()
	await expect(questions.getByRole("listitem")).toHaveCount(5)
	await questions.getByRole("button", { name: web("conversations.previousPage") }).click()
	await expect(first).toBeVisible()
	const selectedReport = new URL(page.url()).searchParams.get("report")
	await page.getByRole("combobox", { name: web("analysis.nextRunPeriod") }).click()
	await page.getByRole("option", { name: web("dashboard.range7d"), exact: true }).click()
	await page.getByRole("button", { name: web("analysis.run"), exact: true }).click()
	await expect(first).toBeVisible()
	await expect(page.getByRole("button", { name: web("analysis.viewNew") })).toBeVisible({
		timeout: REPORT_READY_TIMEOUT_MS,
	})
	expect(new URL(page.url()).searchParams.get("report")).toBe(selectedReport)
	await page.getByRole("button", { name: web("analysis.viewNew") }).click()
	await expect.poll(() => new URL(page.url()).searchParams.get("report")).not.toBe(selectedReport)
	await expect(first).toContainText(web("analysis.chatCount", { count: 3 }))
	const history = page.getByRole("combobox", { name: web("analysis.savedReports") })
	await history.click()
	const options = page.getByRole("option")
	await expect(options).toHaveCount(2)
	await options.last().click()
	await expect.poll(() => new URL(page.url()).searchParams.get("report")).toBe(selectedReport)
	await expect(first).toBeVisible()
	await page.setViewportSize({ width: 390, height: 844 })
	await expectRunPlacement(page, true)
})

test("analysis readers cannot run reports and operators without readable pages return to account", async ({
	page,
	adminRequest,
	agent,
}) => {
	const reader = { username: crypto.randomUUID().replaceAll("-", ""), password: "analysis-reader-password" }
	await createInvitedMember(adminRequest, reader)
	await expect(await adminRequest.post("/api/auth/login", { data: ADMIN })).toBeOK()
	const usersResponse = await adminRequest.get("/api/users")
	await expect(usersResponse).toBeOK()
	const { users } = (await usersResponse.json()) as { users: Array<{ id: string; username: string }> }
	const user = users.find(({ username }) => username === reader.username)
	assert(user, "Invited reader is missing")
	const roleResponse = await adminRequest.post("/api/roles", {
		data: { name: "Analysis readers", permissions: [] },
	})
	await expect(roleResponse).toBeOK()
	const { role } = (await roleResponse.json()) as { role: { id: string } }
	await expect(
		await adminRequest.put(`/api/roles/${role.id}/agents/${agent.id}`, {
			data: { permissions: ["conversations:read"] },
		}),
	).toBeOK()
	await expect(await adminRequest.put(`/api/users/${user.id}/roles`, { data: { roleIds: [role.id] } })).toBeOK()
	const createRequests: Array<string> = []
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/reports")) createRequests.push(request.url())
	})
	await openDashboard(page, reader, `/dashboard/analysis?agent=${agent.id}`)
	await expect(page.getByText(web("analysis.emptyReadOnly"), { exact: true })).toBeVisible()
	await expect(page.getByRole("button", { name: web("analysis.run"), exact: true })).toHaveCount(0)
	expect(createRequests).toHaveLength(0)
	const denied = await page.request.post(`/api/analysis/agents/${agent.id}/reports`, {
		data: { period: "30", language: "en", requestId: crypto.randomUUID() },
	})
	expect(denied.status()).toBe(403)
	await expect(denied.json()).resolves.toMatchObject({ code: "permission-denied" })
	await expect(await adminRequest.delete(`/api/roles/${role.id}/agents/${agent.id}`)).toBeOK()
	await page.reload()
	await expect(page).toHaveURL(/\/dashboard\/account$/)
	await expect(page.getByRole("heading", { name: web("account.heading"), exact: true })).toBeVisible()
	await expect(page.getByRole("link", { name: web("nav.analysis"), exact: true })).toHaveCount(0)
	await expect(page.getByRole("button", { name: web("analysis.run"), exact: true })).toHaveCount(0)
	expect(createRequests).toHaveLength(0)
	await expect(await adminRequest.delete(`/api/users/${user.id}`)).toBeOK()
	await expect(await adminRequest.delete(`/api/roles/${role.id}`)).toBeOK()
})
