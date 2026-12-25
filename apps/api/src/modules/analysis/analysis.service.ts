import type { SupportedLanguage } from "@talqo/shared"

import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { isForeignKeyViolation } from "@/lib/pg-error.ts"
import { UnusableConfigurationError } from "@/modules/ai-provider/ai-provider.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"

import type { AnalysisPeriod, ItemKind, ReportView } from "./analysis.types.ts"

import * as repository from "./analysis.repository.ts"
import { compatibleModels, prepareAnalysisModels, processReport } from "./analysis.worker.ts"

const ANALYSIS_PAGE_SIZE = 20
const QUESTIONS_PAGE_SIZE = 5
const POLL_INTERVAL_MS = 2000
const MILLISECONDS_PER_DAY = 86_400_000
class AnalysisNotFoundError extends ApiError {
	constructor() {
		super(PROBLEM_CODES.ANALYSIS_NOT_FOUND, HTTP_STATUS.NOT_FOUND)
	}
}
class AnalysisNotRetryableError extends ApiError {
	constructor() {
		super(PROBLEM_CODES.ANALYSIS_NOT_RETRYABLE, HTTP_STATUS.CONFLICT)
	}
}
function view(report: repository.StoredReportView): ReportView {
	return {
		id: report.id,
		agentId: report.agentId,
		language: report.language,
		period: report.period,
		from: report.from?.toISOString() ?? null,
		until: report.until.toISOString(),
		createdAt: report.createdAt.toISOString(),
		status: report.status,
		stage: report.stage,
		revision: report.revision,
		retryable: report.retryable,
		error: report.error,
		empty: report.empty,
	}
}
async function requireRead(id: string, actorId: string) {
	const report = await repository.findReport(id)
	if (!report) throw new AnalysisNotFoundError()
	await roles.requireAgentPermission(
		actorId,
		report.agentId,
		roles.AgentPermission.ConversationsRead,
		PROBLEM_CODES.ANALYSIS_NOT_FOUND,
	)
	return report
}
async function requireRun(agentId: string, actorId: string) {
	await roles.requireAgentPermission(actorId, agentId, roles.AgentPermission.ConversationsRead)
	await roles.requireAgentPermission(actorId, agentId, roles.AgentPermission.AnalysisRun)
}
export async function listReports(input: { agentId: string; page: number }, actorId: string) {
	await roles.requireAgentPermission(actorId, input.agentId, roles.AgentPermission.ConversationsRead)
	const result = await repository.listReports(input.agentId, input.page, ANALYSIS_PAGE_SIZE)
	return {
		reports: result.reports.map(view),
		page: input.page,
		pageSize: ANALYSIS_PAGE_SIZE,
		total: result.total,
		latest: result.latest ? view(result.latest) : null,
		active: result.active ? view(result.active) : null,
	}
}
export async function getReport(id: string, actorId: string): Promise<ReportView> {
	return view(await requireRead(id, actorId))
}
async function configuredModels() {
	try {
		return await prepareAnalysisModels()
	} catch (error) {
		if (error instanceof UnusableConfigurationError)
			throw new ApiError(PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION, HTTP_STATUS.BAD_REQUEST)
		throw error
	}
}
export async function createReport(
	input: { agentId: string; period: AnalysisPeriod; language: SupportedLanguage; requestId: string },
	actorId: string,
): Promise<ReportView> {
	await requireRun(input.agentId, actorId)
	const submission = await repository.findSubmission(input.agentId, input.requestId)
	if (submission?.action === "create") return getReport(submission.reportId, actorId)
	const models = await configuredModels()
	const until = new Date()
	const from =
		input.period === "all" ? null : new Date(until.getTime() - (Number(input.period) - 1) * MILLISECONDS_PER_DAY)
	from?.setUTCHours(0, 0, 0, 0)
	try {
		const id = await repository.createReport(
			{
				id: crypto.randomUUID(),
				agentId: input.agentId,
				creatorId: actorId,
				language: input.language,
				period: input.period,
				from,
				until,
				extractionKey: models.extraction.key,
				textKey: models.text.key,
				embeddingKey: models.embedding.identity,
				pipelineVersion: models.pipelineVersion,
			},
			input.requestId,
		)
		return await getReport(id, actorId)
	} catch (error) {
		if (isForeignKeyViolation(error)) throw new AnalysisNotFoundError()
		throw error
	}
}
export async function retryReport(id: string, requestId: string, actorId: string): Promise<ReportView> {
	const report = await requireRead(id, actorId)
	await requireRun(report.agentId, actorId)
	const submission = await repository.findSubmission(report.agentId, requestId)
	if (submission?.action === "retry" && submission.reportId === id) return view(report)
	if (!compatibleModels(report, await configuredModels())) throw new AnalysisNotRetryableError()
	if (!(await repository.retryReport(report, requestId))) throw new AnalysisNotRetryableError()
	return getReport(id, actorId)
}
export async function cancelReport(id: string, actorId: string): Promise<ReportView> {
	const report = await requireRead(id, actorId)
	await requireRun(report.agentId, actorId)
	await repository.cancelReport(id)
	return getReport(id, actorId)
}
export async function listItems(id: string, kind: ItemKind, page: number, actorId: string) {
	const report = await requireRead(id, actorId)
	const pageSize = kind === "question" ? QUESTIONS_PAGE_SIZE : ANALYSIS_PAGE_SIZE
	return { ...(await repository.listItems(report, kind, page, pageSize)), page, pageSize }
}
export async function itemEvidence(id: string, itemId: string, actorId: string) {
	const report = await requireRead(id, actorId)
	const examples = await repository.itemEvidence(report, itemId)
	if (!examples.length) throw new AnalysisNotFoundError()
	return { examples }
}
export async function processNextReportInternal(): Promise<void> {
	await repository.withWorkerLock(async () => {
		const report = await repository.claimReport()
		if (report) await processReport(report)
	})
}
export async function runAnalysisLoop(): Promise<never> {
	while (true) {
		await processNextReportInternal().catch((error: unknown) =>
			console.error("analysis.worker.failed", {
				errorType: error instanceof Error ? error.constructor.name : typeof error,
			}),
		)
		await Bun.sleep(POLL_INTERVAL_MS)
	}
}
