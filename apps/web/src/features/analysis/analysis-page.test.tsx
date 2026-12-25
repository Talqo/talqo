import type { GetAnalysisReport200 } from "@/api/generated/models/analysis/getAnalysisReport200.zod"

import { getListAgentsUrl } from "@/api/generated/agent/agent"
import {
	getCancelAnalysisReportUrl,
	getCreateAnalysisReportUrl,
	getGetAnalysisEvidenceUrl,
	getGetAnalysisItemsUrl,
	getGetAnalysisReportsUrl,
	getGetAnalysisReportUrl,
	getRetryAnalysisReportUrl,
} from "@/api/generated/analysis/analysis"
import { getGetMyPermissionsUrl } from "@/api/generated/roles/roles"
import { json, problem, type RecordedRequest, recordRequest } from "@/testing/api-responses"
import { act, createTestHarness, settle } from "@/testing/component-harness"
import { click, findButton, findCombobox } from "@/testing/dom"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { z } from "zod"

import type { AnalysisSearch } from "./analysis-search"

const { AnalysisPage } = await import("./analysis-page")
const { parseAnalysisSearch } = await import("./analysis-search")
const { renderRouter } = await import("@/testing/router")
const { createMemoryHistory, createRootRoute, createRouter } = await import("@tanstack/react-router")
const { useState } = await import("react")
const { t } = await import("i18next")

type Report = GetAnalysisReport200["report"]
const AGENT = "11111111-1111-4111-8111-111111111111"
const OTHER_AGENT = "44444444-4444-4444-8444-444444444444"
const REPORT = "22222222-2222-4222-8222-222222222222"
const BACKGROUND_PATHS = new Set([getListAgentsUrl(), getGetMyPermissionsUrl()])
const REPORT_HISTORY_PATHS = new Set([getGetAnalysisReportsUrl(AGENT), getGetAnalysisReportsUrl(OTHER_AGENT)])
let reports: Array<Report>
let permissions: Array<string>
let requests: Array<RecordedRequest>
let evidenceFails: boolean
let detailFails: boolean
let historyPageSize: number
let hideHistory: boolean
let failRetry: boolean
let questionTotal: number
let harness: ReturnType<typeof createTestHarness>

function savedReport(overrides: Partial<Report> = {}): Report {
	return {
		id: REPORT,
		agentId: AGENT,
		language: "en",
		period: "30",
		from: "2026-11-08T00:00:00Z",
		until: "2026-12-07T12:00:00Z",
		createdAt: "2026-12-07T12:00:00Z",
		status: "ready",
		stage: "finished",
		revision: 1,
		retryable: false,
		error: null,
		empty: false,
		...overrides,
	}
}
const button = (label: string) => findButton(label, harness.host)
async function expandFinding() {
	const finding = [...harness.host.querySelectorAll<HTMLButtonElement>("li button")].find((item) =>
		item.textContent?.includes("Shipping price unanswered"),
	)
	if (!finding) throw new Error("Missing finding")
	await act(async () => finding.click())
	await settled()
	return finding
}
async function settled() {
	await settle()
	while (harness.queryClient.isFetching() || harness.queryClient.isMutating()) await settle()
	await settle()
}
function Harness({ initial }: { initial: AnalysisSearch }) {
	const [search, setSearch] = useState(initial)
	return <AnalysisPage search={search} onSearchChange={setSearch} />
}
async function renderPage(initial: AnalysisSearch = {}) {
	const rootRoute = createRootRoute({ component: () => <Harness initial={initial} /> })
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
	await renderRouter(harness.root, harness.queryClient, router)
	await settled()
}
beforeEach(() => {
	reports = [savedReport()]
	permissions = ["conversations:read", "analysis:run"]
	requests = []
	evidenceFails = false
	detailFails = false
	historyPageSize = 20
	hideHistory = false
	failRetry = false
	questionTotal = 1
	harness = createTestHarness({
		fetch: (async (input, init) => {
			const request = recordRequest(requests, input, init)
			const url = new URL(request.url, "http://localhost")
			if (url.pathname === getListAgentsUrl())
				return json({
					agents: [
						{ id: AGENT, name: "Shop", permissions },
						{ id: OTHER_AGENT, name: "Support", permissions: ["conversations:read", "analysis:run"] },
					],
				})
			if (url.pathname === getGetMyPermissionsUrl()) return json({ permissions: [], agentPermissions: [] })
			if (request.method === "POST") {
				const cancelling = reports.find((report) => url.pathname === getCancelAnalysisReportUrl(report.id))
				const retrying = reports.find((report) => url.pathname === getRetryAnalysisReportUrl(report.id))
				if (
					url.pathname === getCreateAnalysisReportUrl(AGENT) ||
					url.pathname === getCreateAnalysisReportUrl(OTHER_AGENT)
				) {
					reports = [
						savedReport({
							id: crypto.randomUUID(),
							createdAt: "2026-12-07T14:00:00Z",
							status: "queued",
							stage: "snapshot",
							revision: 0,
						}),
						...reports,
					]
				} else if (cancelling) {
					reports = reports.map((report) =>
						report.status === "running" ? { ...report, status: "cancelled", retryable: true } : report,
					)
				} else if (retrying) {
					if (failRetry) return problem("provider-error", 500)
					reports = [savedReport({ status: "running", stage: "extraction", retryable: false })]
				} else throw new Error(`Unexpected mutation ${url.pathname}`)
				return json({ report: reports[0] })
			}
			if (url.pathname === getGetAnalysisReportsUrl(AGENT) || url.pathname === getGetAnalysisReportsUrl(OTHER_AGENT)) {
				const page = Number(url.searchParams.get("page") ?? 1)
				if (hideHistory)
					return json({ reports: [], total: 0, page, pageSize: historyPageSize, latest: null, active: null })
				return json({
					reports: reports.slice((page - 1) * historyPageSize, page * historyPageSize),
					total: reports.length,
					page,
					pageSize: historyPageSize,
					latest: reports.find((report) => report.revision > 0) ?? null,
					active: reports.find((report) => report.status === "queued" || report.status === "running") ?? null,
				})
			}
			if (
				reports.some((report) =>
					["finding-one", "question-one"].some(
						(itemId) => url.pathname === getGetAnalysisEvidenceUrl(report.id, itemId),
					),
				)
			) {
				if (evidenceFails) return problem("internal-error", 500)
				return json({
					examples: [1, 2, 3].map((number) => ({
						conversationId: `source-${number}`,
						messages: [
							{
								messageId: `message-${number}`,
								role: "user",
								quote: `Question ${number} in the original language`,
							},
						],
					})),
				})
			}
			const kind = url.searchParams.get("kind")
			const page = Number(url.searchParams.get("page") ?? 1)
			const itemsReport =
				kind === "finding" || kind === "question"
					? reports.find(
							(report) =>
								url.pathname ===
								new URL(getGetAnalysisItemsUrl(report.id, { kind, page }), "http://localhost").pathname,
						)
					: undefined
			if (itemsReport) {
				const pageSize = 20
				const total = kind === "question" ? questionTotal : 1
				const pages = Math.max(1, Math.ceil(total / pageSize))
				return json({
					page,
					pageSize,
					total,
					items:
						page > pages
							? []
							: [
									{
										id: `${kind}-one`,
										kind,
										title: kind === "finding" ? "Shipping price unanswered" : "What does shipping cost?",
										category: kind === "finding" ? "no_answer" : null,
										explanation: "The reply only gave delivery timing.",
										advice: kind === "finding" ? "Check the published shipping prices." : "",
										chatCount: itemsReport.revision > 1 ? 5 : 3,
									},
								],
				})
			}
			const report = reports.find((item) => url.pathname === getGetAnalysisReportUrl(item.id))
			if (report) {
				if (detailFails) return problem("internal-server-error", 500)
				return json({ report })
			}
			throw new Error(`Unexpected request ${request.url}`)
		}) as typeof fetch,
	})
})
afterEach(async () => {
	await harness.dispose()
})

test.each(["ready", "failed", "cancelled"] as const)(
	"stops polling a deep-linked %s report absent from history",
	async (status) => {
		hideHistory = true
		reports = [savedReport({ status })]
		await renderPage({ agent: AGENT, report: REPORT })
		const selectedRequests = () =>
			requests.filter(
				(request) => new URL(request.url, "http://localhost").pathname === getGetAnalysisReportUrl(REPORT),
			).length
		const historyRequests = () =>
			requests.filter(
				(request) => new URL(request.url, "http://localhost").pathname === getGetAnalysisReportsUrl(AGENT),
			).length
		expect(selectedRequests()).toBe(1)
		expect(historyRequests()).toBe(1)
		await act(async () => {
			await Bun.sleep(2200)
		})
		await settled()
		expect(selectedRequests()).toBe(1)
		expect(historyRequests()).toBe(1)
	},
)

test("validates shared report filters and discards malformed identifiers and pages", () => {
	expect(
		parseAnalysisSearch({
			agent: AGENT,
			report: REPORT,
			days: "7",
			findingsPage: "2",
			questionsPage: 1,
			historyPage: -1,
		}),
	).toEqual({
		agent: AGENT,
		report: REPORT,
		days: 7,
		findingsPage: 2,
		questionsPage: undefined,
		historyPage: undefined,
	})
	expect(parseAnalysisSearch({ agent: "bad", report: "", findingsPage: Infinity, questionsPage: 1.5 })).toMatchObject({
		agent: undefined,
		report: undefined,
		findingsPage: undefined,
		questionsPage: undefined,
	})
})
test("read-only operators can inspect evidence but cannot run or retry reports", async () => {
	permissions = ["conversations:read"]
	reports = [savedReport({ status: "incomplete", retryable: true })]
	await renderPage()
	expect(harness.host.textContent).toContain(t("analysis.incomplete"))
	expect(harness.host.textContent).not.toContain(t("analysis.run"))
	expect(harness.host.textContent).not.toContain(t("common.retry"))
	expect(
		[...harness.host.querySelectorAll("button")].filter(
			(candidate) => candidate.textContent?.trim() === t("common.retry"),
		),
	).toHaveLength(0)
	const finding = await expandFinding()
	expect(harness.host.textContent).toContain("Check the published shipping prices.")
	expect(harness.host.querySelectorAll("blockquote")).toHaveLength(1)
	await act(async () => button(t("analysis.moreExamples")).click())
	expect(harness.host.querySelectorAll("blockquote")).toHaveLength(3)
	expect(harness.host.querySelector("a")?.getAttribute("href")).toBe("/dashboard/conversations/source-1")
	await act(async () => button(t("analysis.fewerExamples")).click())
	expect(harness.host.querySelectorAll("blockquote")).toHaveLength(1)
	await act(async () => finding.click())
	expect(harness.host.querySelectorAll("blockquote")).toHaveLength(0)
	expect(requests.filter((request) => request.method === "POST")).toHaveLength(0)
})
test("read-only operators cannot cancel a running report", async () => {
	permissions = ["conversations:read"]
	reports = [savedReport({ status: "running", stage: "extraction" })]
	await renderPage({ agent: AGENT, report: REPORT })
	expect(harness.host.textContent).toContain(t("analysis.stageExtraction"))
	expect(harness.host.textContent).not.toContain(t("analysis.cancel"))
	expect(requests.filter((request) => request.method === "POST")).toHaveLength(0)
})
test("evidence loading can be retried without discarding the expanded finding", async () => {
	evidenceFails = true
	await renderPage()
	const finding = await expandFinding()
	expect(finding.getAttribute("aria-expanded")).toBe("true")
	evidenceFails = false
	await act(async () => button(t("common.retry")).click())
	await settled()
	expect(harness.host.querySelectorAll("blockquote")).toHaveLength(1)
})
test("retries incomplete work and keeps the saved findings visible during processing", async () => {
	reports = [savedReport({ status: "incomplete", retryable: true })]
	await renderPage()
	await act(async () => button(t("common.retry")).click())
	await settled()
	expect(
		z
			.object({ requestId: z.uuid() })
			.safeParse(requests.find((request) => request.url === getRetryAnalysisReportUrl(REPORT))?.body).success,
	).toBe(true)
	expect(harness.host.textContent).toContain(t("analysis.stageExtraction"))
	expect(harness.host.textContent).toContain("Shipping price unanswered")
	await act(async () => button(t("analysis.cancel")).click())
	expect(requests.some((request) => request.url === getCancelAnalysisReportUrl(REPORT))).toBe(false)
	expect(harness.host.textContent).toContain(t("analysis.cancelConfirm"))
	await act(async () => button(t("analysis.keepRunning")).click())
	expect(harness.host.textContent).not.toContain(t("analysis.cancelConfirm"))
	expect(requests.some((request) => request.url === getCancelAnalysisReportUrl(REPORT))).toBe(false)
	await act(async () => button(t("analysis.cancel")).click())
	await act(async () => button(t("analysis.confirmCancel")).click())
	await settled()
	expect(harness.host.textContent).toContain(t("analysis.cancelled"))
	expect(harness.host.textContent).toContain("Shipping price unanswered")
})
test.each([
	{ status: "failed" as const, error: "snapshot_failed", label: "analysis.snapshotFailed" },
	{ status: "failed" as const, error: "configuration_changed", label: "analysis.configurationChanged" },
	{ status: "failed" as const, error: "processing_failed", label: "analysis.failed" },
	{ status: "cancelled" as const, error: null, label: "analysis.cancelled" },
])(
	"explains an unusable $status report with $error without displaying successful results",
	async ({ status, error, label }) => {
		reports = [savedReport({ status, error, revision: 0 })]
		await renderPage({ report: REPORT })
		expect(harness.host.textContent).toContain(t(label))
		expect(harness.host.querySelectorAll("li")).toHaveLength(0)
	},
)
test("clears an earlier failed action when a later action starts", async () => {
	reports = [savedReport({ status: "incomplete", retryable: true })]
	failRetry = true
	await renderPage()
	await act(async () => button(t("common.retry")).click())
	await settled()
	expect(harness.host.textContent).toContain(t("problems.provider-error"))
	failRetry = false
	await act(async () => button(t("analysis.run")).click())
	await settled()
	expect(harness.host.textContent).not.toContain(t("problems.provider-error"))
	expect(harness.host.textContent).toContain(t("analysis.queued"))
})
test("starts an empty agent only on explicit request and displays queued progress", async () => {
	reports = []
	await renderPage()
	expect(requests.filter((request) => request.method === "POST")).toHaveLength(0)
	await act(async () => button(t("analysis.run")).click())
	await settled()
	const sent = z
		.object({ period: z.string(), language: z.string(), requestId: z.uuid() })
		.parse(requests.find((request) => request.method === "POST")?.body)
	expect(sent).toMatchObject({ period: "30", language: "en" })
	expect(harness.host.textContent).toContain(t("analysis.queued"))
	expect(button(t("analysis.run")).disabled).toBe(true)
})
test("replaces a failed report with a new run and shows only the new failure", async () => {
	reports = [savedReport({ status: "failed", error: "provider_failed", revision: 0 })]
	await renderPage({ agent: AGENT, report: REPORT })
	expect(harness.host.textContent).toContain(t("analysis.failed"))
	await act(async () => button(t("analysis.run")).click())
	await settled()
	expect(harness.host.textContent).toContain(t("analysis.queued"))
	expect(harness.host.textContent).not.toContain(t("analysis.failed"))
	const attempt = reports[0]
	if (!attempt) throw new Error("Missing new report")
	expect(attempt.id).not.toBe(REPORT)
	reports[0] = { ...attempt, status: "failed", error: "provider_failed" }
	await refreshHistory()
	expect(harness.host.textContent?.split(t("analysis.failed"))).toHaveLength(2)
})

test("starts replacement report results on their first pages", async () => {
	reports = [savedReport({ status: "failed", error: "provider_failed", revision: 0 })]
	await renderPage({ agent: AGENT, report: REPORT, findingsPage: 3, questionsPage: 4, historyPage: 2 })
	await act(async () => button(t("analysis.run")).click())
	await settled()
	const attempt = reports[0]
	if (!attempt) throw new Error("Missing new report")
	reports[0] = { ...attempt, status: "ready", stage: "finished", revision: 1 }
	await refreshHistory()
	const pages = requests
		.map((request) => new URL(request.url, "http://localhost"))
		.filter((url) => {
			const kind = url.searchParams.get("kind")
			if (kind !== "finding" && kind !== "question") return false
			const expected = new URL(
				getGetAnalysisItemsUrl(attempt.id, { kind, page: Number(url.searchParams.get("page")) }),
				"http://localhost",
			)
			return url.pathname === expected.pathname
		})
		.map((url) => [url.searchParams.get("kind"), url.searchParams.get("page")])
	expect(pages).toEqual([
		["finding", "1"],
		["question", "1"],
	])
})

test("does not stack a newer failure onto an older failed report", async () => {
	const attempt = savedReport({
		id: "33333333-3333-4333-8333-333333333333",
		createdAt: "2026-12-07T13:00:00Z",
		status: "failed",
		error: "provider_failed",
		revision: 0,
	})
	reports = [attempt, savedReport({ status: "failed", error: "processing_failed", revision: 0 })]
	await renderPage({ agent: AGENT, report: REPORT })
	expect(harness.host.textContent?.split(t("analysis.failed"))).toHaveLength(2)
	reports[0] = { ...attempt, status: "running", stage: "extraction" }
	await refreshHistory()
	expect(harness.host.textContent).toContain(t("analysis.stageExtraction"))
	expect(harness.host.textContent).not.toContain(t("analysis.failed"))
})
function nonBackgroundRequests() {
	return requests.filter((request) => !BACKGROUND_PATHS.has(new URL(request.url, "http://localhost").pathname))
}
test("renders access denied without fetching reports for an agent the operator cannot read", async () => {
	permissions = []
	await renderPage({ agent: AGENT })
	expect(harness.host.textContent).toContain(t("permissions.accessDeniedTitle"))
	expect(harness.host.textContent).not.toContain(t("analysis.chooseAgent"))
	expect(nonBackgroundRequests()).toHaveLength(0)
})
test("shows the agent chooser for an unknown agent URL instead of access denied", async () => {
	await renderPage({ agent: "33333333-3333-4333-8333-333333333333" })
	expect(harness.host.textContent).toContain(t("analysis.chooseAgent"))
	expect(harness.host.textContent).not.toContain(t("permissions.accessDeniedTitle"))
	expect(harness.host.querySelector(`[aria-label="${t("dashboard.agentLabel")}"]`)).not.toBeNull()
	expect(nonBackgroundRequests()).toHaveLength(0)
})
test("clears an action error after switching to another agent", async () => {
	reports = [savedReport({ status: "incomplete", retryable: true })]
	failRetry = true
	await renderPage({ agent: AGENT, report: REPORT })
	await act(async () => button(t("common.retry")).click())
	await settled()
	expect(harness.host.textContent).toContain(t("problems.provider-error"))
	await click(findCombobox(t("dashboard.agentLabel"), harness.host))
	const support = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
		(option) => option.textContent?.trim() === "Support",
	)
	if (!support) throw new Error("Support option not rendered")
	await click(support)
	await settled()
	expect(harness.host.textContent).toContain("Support")
	expect(harness.host.textContent).not.toContain(t("problems.provider-error"))
})
test("offers first-page recovery when a report revision shrinks past the selected question page", async () => {
	questionTotal = 100
	reports = [savedReport({ revision: 2 })]
	await renderPage({ agent: AGENT, report: REPORT, questionsPage: 5 })
	expect(harness.host.textContent).toContain(t("conversations.pageOf", { page: 5, pages: 5 }))
	expect(harness.host.textContent).toContain("What does shipping cost?")
	questionTotal = 1
	reports = [savedReport({ revision: 3 })]
	await refreshHistory()
	await settled()
	expect(harness.host.textContent).toContain(t("analysis.pageEmptyDescription"))
	expect(harness.host.querySelector(`nav[aria-label="${t("analysis.questions")}"]`)).toBeNull()
	await act(async () => button(t("analysis.firstPage")).click())
	await settled()
	expect(harness.host.textContent).not.toContain(t("analysis.pageEmptyDescription"))
	expect(harness.host.querySelector(`nav[aria-label="${t("analysis.questions")}"]`)).toBeNull()
	expect(harness.host.textContent).toContain("What does shipping cost?")
})

async function refreshHistory() {
	await act(async () => {
		await harness.queryClient.invalidateQueries({
			predicate: ({ queryKey }) => typeof queryKey[0] === "string" && REPORT_HISTORY_PATHS.has(queryKey[0]),
		})
	})
	await settled()
}

test("shows a newer failed attempt while keeping a saved report and older history page open", async () => {
	historyPageSize = 1
	const attempt = savedReport({
		id: "33333333-3333-4333-8333-333333333333",
		createdAt: "2026-12-07T13:00:00Z",
		status: "running",
		revision: 0,
	})
	reports = [attempt, savedReport()]
	await renderPage({ agent: AGENT, report: REPORT, historyPage: 2 })
	expect(harness.host.textContent).toContain(t("analysis.mayLeave"))
	reports[0] = { ...attempt, status: "failed", error: "processing_failed", retryable: true }
	await refreshHistory()
	expect(harness.host.textContent).toContain(t("analysis.failed"))
	expect(harness.host.textContent).toContain("Shipping price unanswered")
	expect(harness.host.textContent).toContain(t("conversations.pageOf", { page: 2, pages: 2 }))
	const itemsPaths = new Set(
		(["finding", "question"] as const).map(
			(kind) => new URL(getGetAnalysisItemsUrl(attempt.id, { kind, page: 1 }), "http://localhost").pathname,
		),
	)
	expect(requests.filter((request) => itemsPaths.has(new URL(request.url, "http://localhost").pathname))).toHaveLength(
		0,
	)
	await act(async () => button(t("common.retry")).click())
	await settled()
	expect(requests.find((request) => request.url === getRetryAnalysisReportUrl(attempt.id))).toBeDefined()
})

test("keeps the cached report visible when a background refresh fails", async () => {
	reports = [savedReport({ status: "incomplete", retryable: true })]
	await renderPage({ agent: AGENT, report: REPORT })
	expect(harness.host.textContent).toContain("Shipping price unanswered")
	detailFails = true
	reports = [savedReport({ revision: 2 })]
	await refreshHistory()
	await settled()
	expect(harness.host.textContent).toContain(t("problems.internal-server-error"))
	expect(harness.host.textContent).toContain("Shipping price unanswered")
	expect(harness.host.textContent).toContain("What does shipping cost?")
})

test("refreshes a selected report when another operator publishes its retried revision", async () => {
	reports = [savedReport({ status: "incomplete", retryable: true })]
	await renderPage({ agent: AGENT, report: REPORT })
	expect(harness.host.textContent).toContain(t("analysis.incomplete"))
	reports = [savedReport({ status: "running", stage: "extraction" })]
	await refreshHistory()
	expect(harness.host.textContent).toContain(t("analysis.stageExtraction"))
	expect(harness.host.textContent).not.toContain(t("analysis.incomplete"))
	reports = [savedReport({ revision: 2 })]
	await refreshHistory()
	await settled()
	expect(harness.host.textContent).not.toContain(t("analysis.incomplete"))
	expect(
		[...harness.host.querySelectorAll("li button")].filter((item) =>
			item.textContent?.includes(t("analysis.chatCount", { count: 5 })),
		),
	).toHaveLength(2)
	expect(requests.filter((request) => request.method === "POST")).toHaveLength(0)
	const detailRequests = () => requests.filter((request) => request.url === getGetAnalysisReportUrl(REPORT)).length
	const before = detailRequests()
	await refreshHistory()
	expect(detailRequests()).toBe(before)
})
