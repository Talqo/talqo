import type { ListAgents200 } from "@/api/generated/models/agent/listAgents200.zod"
import type { GetAnalysisReport200 } from "@/api/generated/models/analysis/getAnalysisReport200.zod"
import type { GetAnalysisReports200 } from "@/api/generated/models/analysis/getAnalysisReports200.zod"

import { useListAgents } from "@/api/generated/agent/agent"
import { useGetAnalysisReport, useGetAnalysisReports } from "@/api/generated/analysis/analysis"
import { PageHeader } from "@/components/page-header"
import { PagePagination } from "@/components/page-pagination"
import { ProblemAlert } from "@/components/problem-alert"
import { ProviderNoticeBanner } from "@/features/ai-configuration/provider-notice-banner"
import { AccessDenied } from "@/features/permissions/components/access-denied"
import { AgentFilter } from "@/features/statistics/components/agent-filter"
import { RangeFilter } from "@/features/statistics/components/range-filter"
import { agentLineColor } from "@/features/statistics/components/stats-charts"
import { DEFAULT_STATS_DAYS, type StatsDays } from "@/features/statistics/ranges"
import { useLanguage } from "@/lib/use-language"
import { Button } from "@talqo/ui/components/button"
import { EmptyState } from "@talqo/ui/components/empty-state"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@talqo/ui/components/select"
import { Skeleton } from "@talqo/ui/components/skeleton"
import { ChartNoAxesCombined } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import type { AnalysisSearch } from "./analysis-search"

import { AnalysisResults } from "./analysis-results"
import { useAnalysisRun } from "./use-analysis-run"

type Report = GetAnalysisReport200["report"]
type SearchProps = {
	search: AnalysisSearch
	onSearchChange: (search: AnalysisSearch, options?: { replace: boolean }) => void
}
type RunActions = ReturnType<typeof useAnalysisRun>
const REFRESH_INTERVAL_MS = 2000
function reportHistoryRefetchInterval(query: { state: { data?: { data?: GetAnalysisReports200 } } }) {
	return query.state.data?.data?.active ? REFRESH_INTERVAL_MS : false
}
const stageLabels = {
	snapshot: "analysis.stageSnapshot",
	extraction: "analysis.stageExtraction",
	grouping: "analysis.stageGrouping",
	synthesis: "analysis.stageSynthesis",
	finished: "analysis.finished",
} as const
function AnalysisNotice({ children }: { children: ReactNode }) {
	return (
		<output className="rounded-surface p-surface-padding bg-muted/40 block border text-sm">
			<div className="flex flex-wrap items-center justify-between gap-3">{children}</div>
		</output>
	)
}
function ReportPicker({
	report,
	reports,
	onChange,
}: {
	report?: Report
	reports: Array<Report>
	onChange: (id: string) => void
}) {
	const { t } = useTranslation()
	const { language } = useLanguage()
	const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "UTC" })
	function label(value: Report) {
		const until = date.format(new Date(value.until))
		return value.from
			? t("analysis.dateRange", { from: date.format(new Date(value.from)), until })
			: t("analysis.allTimeUntil", { until })
	}
	return (
		<Select
			value={report?.id ?? null}
			onValueChange={(id) => {
				if (id) onChange(id)
			}}
		>
			<SelectTrigger aria-label={t("analysis.savedReports")} className="w-full sm:w-auto sm:min-w-72">
				<SelectValue>{report ? label(report) : t("analysis.savedReports")}</SelectValue>
			</SelectTrigger>
			<SelectContent>
				{reports.map((item) => (
					<SelectItem key={item.id} value={item.id}>
						{label(item)}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	)
}
function ReportNotice({
	report,
	canRun,
	pending,
	onRetry,
}: {
	report: Report
	canRun: boolean
	pending: boolean
	onRetry: () => void
}) {
	const { t } = useTranslation()
	if (report.status !== "incomplete" && report.status !== "failed" && report.status !== "cancelled") return null
	const messages = {
		incomplete: "analysis.incomplete",
		cancelled: "analysis.cancelled",
		failed: "analysis.failed",
	} as const
	let message = t(messages[report.status])
	if (report.error === "snapshot_failed") message = t("analysis.snapshotFailed")
	if (report.error === "configuration_changed") message = t("analysis.configurationChanged")
	if (report.status === "cancelled")
		return (
			<AnalysisNotice>
				<span>{message}</span>
				{canRun && report.retryable && (
					<Button variant="outline" size="sm" disabled={pending} onClick={onRetry}>
						{t("analysis.retry")}
					</Button>
				)}
			</AnalysisNotice>
		)
	return (
		<ProblemAlert
			message={message}
			retryDisabled={pending}
			onRetry={canRun && report.retryable ? onRetry : undefined}
		/>
	)
}
function ReportHistory({
	data,
	report,
	page,
	onSelect,
	onPageChange,
}: {
	data?: GetAnalysisReports200
	report?: Report
	page: number
	onSelect: (id: string) => void
	onPageChange: (page: number) => void
}) {
	const { t } = useTranslation()
	const heading = useRef<HTMLDivElement>(null)
	if (!data?.total) return null
	const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
	return (
		<div className="space-y-3" ref={heading} tabIndex={-1}>
			<ReportPicker report={report} reports={data.reports} onChange={onSelect} />
			{pages > 1 && (
				<PagePagination
					page={page}
					pageCount={pages}
					label={t("analysis.savedReports")}
					onPageChange={(next) => {
						onPageChange(next)
						heading.current?.focus()
					}}
				/>
			)}
		</div>
	)
}
function ReportProgress({ report, canRun, actions }: { report: Report; canRun: boolean; actions: RunActions }) {
	const { t } = useTranslation()
	const [confirmingId, setConfirmingId] = useState<string>()
	const confirming = confirmingId === report.id
	return (
		<AnalysisNotice>
			{confirming ? (
				<>
					<span>{t("analysis.cancelConfirm")}</span>
					<div className="flex items-center gap-2">
						<Button variant="outline" size="sm" disabled={actions.pending} onClick={() => setConfirmingId(undefined)}>
							{t("analysis.keepRunning")}
						</Button>
						<Button
							variant="destructive"
							size="sm"
							disabled={actions.pending}
							onClick={() => {
								setConfirmingId(undefined)
								actions.cancelReport({ reportId: report.id })
							}}
						>
							{t("analysis.confirmCancel")}
						</Button>
					</div>
				</>
			) : (
				<>
					<span>
						{report.status === "queued" ? t("analysis.queued") : t(stageLabels[report.stage])} {t("analysis.mayLeave")}
					</span>
					{canRun && (
						<Button variant="outline" size="sm" disabled={actions.pending} onClick={() => setConfirmingId(report.id)}>
							{t("analysis.cancel")}
						</Button>
					)}
				</>
			)}
		</AnalysisNotice>
	)
}
function NewReportNotice({
	latest,
	report,
	onSelect,
}: {
	latest?: Report | null
	report?: Report
	onSelect: (id: string) => void
}) {
	const { t } = useTranslation()
	if (!latest || !report) return null
	if (latest.id === report.id || latest.createdAt <= report.createdAt) return null
	return (
		<AnalysisNotice>
			<span>{t("analysis.newReportReady")}</span>
			<Button variant="outline" size="sm" onClick={() => onSelect(latest.id)}>
				{t("analysis.viewNew")}
			</Button>
		</AnalysisNotice>
	)
}
function NewAttemptNotice({
	attempt,
	report,
	canRun,
	actions,
}: {
	attempt?: Report
	report?: Report
	canRun: boolean
	actions: RunActions
}) {
	if (
		!attempt ||
		!report ||
		report.revision === 0 ||
		attempt.id === report.id ||
		attempt.createdAt <= report.createdAt ||
		attempt.revision > 0
	)
		return null
	return (
		<ReportNotice
			report={attempt}
			canRun={canRun}
			pending={actions.pending}
			onRetry={() => actions.retryReport({ reportId: attempt.id, data: { requestId: crypto.randomUUID() } })}
		/>
	)
}
function ReportBody({
	report,
	canRun,
	actions,
	search,
	onSearchChange,
}: SearchProps & { report: Report; canRun: boolean; actions: RunActions }) {
	const { t } = useTranslation()
	let content: ReactNode = null
	if (report.revision > 0) {
		content = report.empty ? (
			<EmptyState
				icon={ChartNoAxesCombined}
				title={t("analysis.noConversations")}
				description={t("analysis.noConversationsDescription")}
			/>
		) : (
			<>
				<AnalysisResults
					reportId={report.id}
					revision={report.revision}
					kind="finding"
					page={search.findingsPage ?? 1}
					onPageChange={(page) => onSearchChange({ ...search, findingsPage: page > 1 ? page : undefined })}
				/>
				<AnalysisResults
					reportId={report.id}
					revision={report.revision}
					kind="question"
					page={search.questionsPage ?? 1}
					onPageChange={(page) => onSearchChange({ ...search, questionsPage: page > 1 ? page : undefined })}
				/>
			</>
		)
	}
	return (
		<>
			<ReportNotice
				report={report}
				canRun={canRun}
				pending={actions.pending}
				onRetry={() => actions.retryReport({ reportId: report.id, data: { requestId: crypto.randomUUID() } })}
			/>
			{content}
		</>
	)
}
function SelectedReport({
	query,
	report,
	selectedId,
	active,
	runButton,
	canRun,
	actions,
	search,
	onSearchChange,
}: SearchProps & {
	query: Pick<ReturnType<typeof useGetAnalysisReport>, "isPending" | "isError" | "error" | "refetch">
	report?: Report
	selectedId?: string
	active: boolean
	runButton: ReactNode
	canRun: boolean
	actions: RunActions
}) {
	const { t } = useTranslation()
	if (active && report?.revision === 0) return null
	if (selectedId && query.isPending) return <Skeleton className="h-40 w-full" />
	if (query.isError) return <ProblemAlert error={query.error} onRetry={() => void query.refetch()} />
	if (report)
		return (
			<ReportBody report={report} canRun={canRun} actions={actions} search={search} onSearchChange={onSearchChange} />
		)
	if (active) return null
	const description = canRun ? t("analysis.emptyDescription") : t("analysis.emptyReadOnly")
	return (
		<EmptyState
			icon={ChartNoAxesCombined}
			title={t("analysis.emptyTitle")}
			description={description}
			actions={runButton}
		/>
	)
}
type AgentList = ListAgents200["agents"]

function resolveAgentAccess(allAgents: AgentList, requestedId: string | undefined) {
	const readable = allAgents.filter((agent) => agent.permissions.includes("conversations:read"))
	const requested = requestedId ? allAgents.find((agent) => agent.id === requestedId) : undefined
	const denied =
		requestedId !== undefined
			? requested?.permissions.includes("conversations:read") !== true
			: allAgents.length > 0 && readable.length === 0
	return {
		readable,
		agent: requestedId ? readable.find((agent) => agent.id === requestedId) : readable[0],
		denied,
	}
}
function AgentFilters({
	agents,
	agentId,
	search,
	onSearchChange,
}: SearchProps & { agents: AgentList; agentId?: string }) {
	return (
		<div className="flex flex-wrap items-center gap-4">
			<AgentFilter
				agentLines={agents.map((item, index) => ({ id: item.id, name: item.name, color: agentLineColor(index) }))}
				selectedIds={agentId ? [agentId] : []}
				multiple={false}
				onChange={([id]) => {
					if (id) onSearchChange({ agent: id, days: search.days })
				}}
			/>
		</div>
	)
}
function AnalysisContent({
	pending,
	agent,
	accessDenied,
	filters,
	search,
	onSearchChange,
}: SearchProps & {
	pending: boolean
	agent?: AgentList[number]
	accessDenied: boolean
	filters: ReactNode
}) {
	const { t } = useTranslation()
	const agentId = agent?.id
	const canRun = agent?.permissions.includes("analysis:run") ?? false
	if (pending) return <Skeleton className="h-40 w-full" />
	if (accessDenied) return <AccessDenied />
	if (!agentId)
		return (
			<EmptyState
				icon={ChartNoAxesCombined}
				title={t("analysis.chooseAgent")}
				description={t("analysis.chooseAgentDescription")}
			/>
		)
	return (
		<AgentAnalysis
			agentId={agentId}
			canRun={canRun}
			filters={filters}
			search={search}
			onSearchChange={onSearchChange}
		/>
	)
}
export function AnalysisPage({ search, onSearchChange }: SearchProps) {
	const { t } = useTranslation()
	const agentQuery = useListAgents()
	const { readable: agents, agent, denied } = resolveAgentAccess(agentQuery.data?.data.agents ?? [], search.agent)
	const agentId = agent?.id
	const accessDenied = agentQuery.isSuccess && denied
	const filters = <AgentFilters agents={agents} agentId={agentId} search={search} onSearchChange={onSearchChange} />
	return (
		<div className="space-y-6">
			<PageHeader title={t("analysis.heading")} />
			{(agentQuery.isPending || (!agentId && !accessDenied)) && filters}
			<ProblemAlert error={agentQuery.error} onRetry={() => void agentQuery.refetch()} />
			<AnalysisContent
				pending={agentQuery.isPending}
				agent={agent}
				accessDenied={accessDenied}
				filters={filters}
				search={search}
				onSearchChange={onSearchChange}
			/>
		</div>
	)
}
function useSelectedReport({
	search,
	onSearchChange,
	agentId,
	data,
	latestAttempt,
}: SearchProps & { agentId: string; data?: GetAnalysisReports200; latestAttempt?: Report }) {
	const selectedId = search.report ?? data?.latest?.id ?? data?.active?.id ?? data?.reports[0]?.id
	const knownReport = [data?.active, data?.latest, latestAttempt, ...(data?.reports ?? [])].find(
		(item) => item?.id === selectedId,
	)
	const selectedQuery = useGetAnalysisReport(selectedId ?? "", {
		query: {
			enabled: !!selectedId,
			refetchInterval: (query) => {
				const status = query.state.data?.data.report.status
				return status === "queued" || status === "running" ? REFRESH_INTERVAL_MS : false
			},
		},
	})
	const report = selectedQuery.data?.data.report
	const { refetch } = selectedQuery
	useEffect(() => {
		if (!knownReport || !report) return
		if (
			report.status !== knownReport.status ||
			report.stage !== knownReport.stage ||
			report.revision !== knownReport.revision ||
			report.error !== knownReport.error ||
			report.retryable !== knownReport.retryable
		)
			void refetch()
	}, [knownReport, refetch, report])
	useEffect(() => {
		if (!selectedId || search.report) return
		onSearchChange({ ...search, agent: agentId, report: selectedId }, { replace: true })
	}, [agentId, onSearchChange, search, selectedId])
	return { selectedId, selectedQuery, report }
}
function useReportHistory(agentId: string, page: number) {
	const history = useGetAnalysisReports(agentId, { page }, { query: { refetchInterval: reportHistoryRefetchInterval } })
	const firstPage = useGetAnalysisReports(
		agentId,
		{ page: 1 },
		{ query: { enabled: page > 1, refetchInterval: reportHistoryRefetchInterval } },
	)
	const latestAttempt = (page > 1 ? firstPage.data?.data : history.data?.data)?.reports[0]
	return { history, firstPage: page > 1 ? firstPage : undefined, latestAttempt }
}
function AnalysisToolbar({
	filters,
	runButton,
	pending,
	days,
	onDaysChange,
}: {
	filters: ReactNode
	runButton?: ReactNode
	pending: boolean
	days: StatsDays
	onDaysChange: (days: StatsDays) => void
}) {
	const { t } = useTranslation()
	return (
		<>
			<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
				{filters}
				{runButton !== undefined && (
					<div className="flex flex-col gap-3 sm:flex-row sm:items-center">
						<RangeFilter label={t("analysis.nextRunPeriod")} days={days} onChange={onDaysChange} />
						{runButton}
					</div>
				)}
			</div>
			{pending && <Skeleton className="h-40 w-full" />}
		</>
	)
}
function AgentAnalysis({
	agentId,
	canRun,
	filters,
	search,
	onSearchChange,
}: SearchProps & { agentId: string; canRun: boolean; filters: ReactNode }) {
	const { t } = useTranslation()
	const { language } = useLanguage()
	const period = `${search.days ?? DEFAULT_STATS_DAYS}` as const
	const historyPage = search.historyPage ?? 1
	const { history, firstPage, latestAttempt } = useReportHistory(agentId, historyPage)
	const data = history.data?.data
	const { selectedId, selectedQuery, report } = useSelectedReport({
		search,
		onSearchChange,
		agentId,
		data,
		latestAttempt,
	})
	const matchingReport = report?.agentId === agentId ? report : undefined
	const actions = useAnalysisRun()
	function selectReport(id: string) {
		onSearchChange({ ...search, agent: agentId, report: id, findingsPage: undefined, questionsPage: undefined })
	}
	function selectHistoryPage(page: number) {
		onSearchChange({ ...search, agent: agentId, historyPage: page > 1 ? page : undefined })
	}
	function reportCreated(result: { data: GetAnalysisReport200 }) {
		if (report && report.revision > 0) return
		onSearchChange({
			...search,
			agent: agentId,
			report: result.data.report.id,
			historyPage: undefined,
			findingsPage: undefined,
			questionsPage: undefined,
		})
	}
	function run() {
		actions.createReport({ agentId, data: { period, language, requestId: crypto.randomUUID() } }, reportCreated)
	}
	const runButton = canRun ? (
		<Button disabled={history.isPending || actions.pending || !!data?.active} onClick={run}>
			{t("analysis.run")}
		</Button>
	) : undefined
	const toolbar = (
		<AnalysisToolbar
			filters={filters}
			runButton={runButton}
			pending={history.isPending}
			days={search.days ?? DEFAULT_STATS_DAYS}
			onDaysChange={(days) => onSearchChange({ ...search, agent: agentId, days })}
		/>
	)
	if (history.isPending) return toolbar
	return (
		<>
			{toolbar}
			<ProblemAlert error={history.error} onRetry={() => void history.refetch()} />
			<ProblemAlert error={firstPage?.error} onRetry={() => void firstPage?.refetch()} />
			<ProblemAlert error={actions.error} />
			{canRun && <ProviderNoticeBanner />}
			<ReportHistory
				data={data}
				report={matchingReport}
				page={historyPage}
				onSelect={selectReport}
				onPageChange={selectHistoryPage}
			/>
			{data?.active && <ReportProgress report={data.active} canRun={canRun} actions={actions} />}
			<NewAttemptNotice attempt={latestAttempt} report={report} canRun={canRun} actions={actions} />
			<NewReportNotice latest={data?.latest} report={report} onSelect={selectReport} />
			<SelectedReport
				query={selectedQuery}
				report={matchingReport}
				selectedId={selectedId}
				active={!!data?.active}
				runButton={runButton}
				canRun={canRun}
				actions={actions}
				search={search}
				onSearchChange={onSearchChange}
			/>
		</>
	)
}
