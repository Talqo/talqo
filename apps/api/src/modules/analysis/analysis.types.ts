import type { SupportedLanguage } from "@talqo/shared"

export const FINDING_CATEGORIES = ["no_answer", "unclear_answer", "customer_request"] as const
export type FindingCategory = (typeof FINDING_CATEGORIES)[number]
export const ACTIVE_REPORT_STATUSES = ["queued", "running"] as const
export const REPORT_STATUSES = ["queued", "running", "ready", "incomplete", "failed", "cancelled"] as const
export const REPORT_STAGES = ["snapshot", "extraction", "grouping", "synthesis", "finished"] as const
export const ANALYSIS_PERIODS = ["7", "30", "183", "365", "all"] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]
export type ReportStage = (typeof REPORT_STAGES)[number]
export type AnalysisPeriod = (typeof ANALYSIS_PERIODS)[number]
export type ItemKind = "finding" | "question"
export type ReportView = {
	id: string
	agentId: string
	language: SupportedLanguage
	period: AnalysisPeriod
	from: string | null
	until: string
	createdAt: string
	status: ReportStatus
	stage: ReportStage
	revision: number
	retryable: boolean
	error: string | null
	runNumber: number
	empty: boolean
}
export type SourceItem = {
	id: string
	conversationId: string
	text: string
	advice: string
	category: FindingCategory | null
	evidence: Array<{ messageId: string; quote: string }>
}
export type PublishedItem = {
	kind: ItemKind
	category: FindingCategory | null
	title: string
	explanation: string
	advice: string
	sourceIds: Array<string>
}
export class StaleAnalysisWorkerError extends Error {}
