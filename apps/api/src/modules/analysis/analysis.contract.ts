import { access } from "@/http/access.ts"
import { problemResponse } from "@/http/openapi.ts"
import { PROBLEM_CODES } from "@/http/problem.ts"
import { AgentPermission } from "@/modules/roles/roles.service.ts"
import { createRoute, z } from "@hono/zod-openapi"
import { SUPPORTED_LANGUAGES } from "@talqo/shared"

import { FINDING_CATEGORIES } from "./analysis.extraction.ts"
import { ANALYSIS_PERIODS, REPORT_STAGES, REPORT_STATUSES } from "./analysis.types.ts"

const page = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1)
const reportParams = z.object({ reportId: z.uuid() })
const agentParams = z.object({ agentId: z.uuid() })
const period = z.enum(ANALYSIS_PERIODS)
const reportSchema = z.object({
	id: z.string(),
	agentId: z.string(),
	language: z.enum(SUPPORTED_LANGUAGES),
	period,
	from: z.iso.datetime().nullable(),
	until: z.iso.datetime(),
	createdAt: z.iso.datetime(),
	status: z.enum(REPORT_STATUSES),
	stage: z.enum(REPORT_STAGES),
	revision: z.number().int(),
	retryable: z.boolean(),
	error: z.string().nullable(),
	runNumber: z.number().int(),
	empty: z.boolean(),
})
export const reportResponse = z.object({ report: reportSchema })
export const reportsResponse = z.object({
	reports: z.array(reportSchema),
	latest: reportSchema.nullable(),
	active: reportSchema.nullable(),
	page: z.number().int(),
	pageSize: z.number().int(),
	total: z.number().int(),
})
export const itemsResponse = z.object({
	items: z.array(
		z.object({
			id: z.string(),
			category: z.enum(FINDING_CATEGORIES).nullable(),
			title: z.string(),
			explanation: z.string(),
			advice: z.string(),
			chatCount: z.number().int(),
		}),
	),
	page: z.number().int(),
	pageSize: z.number().int(),
	total: z.number().int(),
})
export const evidenceResponse = z.object({
	examples: z.array(
		z.object({
			conversationId: z.string(),
			messages: z.array(z.object({ role: z.enum(["user", "assistant"]), quote: z.string() })),
		}),
	),
})
const errors = {
	400: problemResponse([PROBLEM_CODES.INVALID_REQUEST, PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION]),
	401: problemResponse([PROBLEM_CODES.AUTHENTICATION_REQUIRED]),
	403: problemResponse([PROBLEM_CODES.PERMISSION_DENIED, PROBLEM_CODES.PASSWORD_CHANGE_REQUIRED]),
	404: problemResponse([PROBLEM_CODES.ANALYSIS_NOT_FOUND, PROBLEM_CODES.AGENT_NOT_FOUND]),
	409: problemResponse([PROBLEM_CODES.ANALYSIS_NOT_RETRYABLE]),
	500: problemResponse([PROBLEM_CODES.INTERNAL_SERVER_ERROR]),
}
const reportResult = {
	...errors,
	200: { content: { "application/json": { schema: reportResponse } }, description: "Saved analysis report" },
}
export const listReportsRoute = createRoute({
	method: "get",
	path: "/agents/{agentId}/reports",
	operationId: "getAnalysisReports",
	tags: ["Analysis"],
	...access.agent(AgentPermission.ConversationsRead),
	request: { params: agentParams, query: z.object({ period, page }) },
	responses: {
		...errors,
		200: { content: { "application/json": { schema: reportsResponse } }, description: "Analysis history" },
	},
})
export const createReportRoute = createRoute({
	method: "post",
	path: "/agents/{agentId}/reports",
	operationId: "createAnalysisReport",
	tags: ["Analysis"],
	...access.agent(AgentPermission.AnalysisRun),
	request: {
		params: agentParams,
		body: {
			content: {
				"application/json": {
					schema: z.object({ period, language: z.enum(SUPPORTED_LANGUAGES), requestId: z.uuid() }).strict(),
				},
			},
			required: true,
		},
	},
	responses: reportResult,
})
export const getReportRoute = createRoute({
	method: "get",
	path: "/reports/{reportId}",
	operationId: "getAnalysisReport",
	tags: ["Analysis"],
	...access.agent(AgentPermission.ConversationsRead),
	request: { params: reportParams },
	responses: reportResult,
})
export const listItemsRoute = createRoute({
	method: "get",
	path: "/reports/{reportId}/items",
	operationId: "getAnalysisItems",
	tags: ["Analysis"],
	...access.agent(AgentPermission.ConversationsRead),
	request: { params: reportParams, query: z.object({ kind: z.enum(["finding", "question"]), page }) },
	responses: {
		...errors,
		200: { content: { "application/json": { schema: itemsResponse } }, description: "Analysis items" },
	},
})
export const evidenceRoute = createRoute({
	method: "get",
	path: "/reports/{reportId}/items/{itemId}/evidence",
	operationId: "getAnalysisEvidence",
	tags: ["Analysis"],
	...access.agent(AgentPermission.ConversationsRead),
	request: { params: reportParams.extend({ itemId: z.uuid() }) },
	responses: {
		...errors,
		200: { content: { "application/json": { schema: evidenceResponse } }, description: "Supporting conversations" },
	},
})
export const retryReportRoute = createRoute({
	method: "post",
	path: "/reports/{reportId}/retry",
	operationId: "retryAnalysisReport",
	tags: ["Analysis"],
	...access.agent(AgentPermission.AnalysisRun),
	request: {
		params: reportParams,
		body: { content: { "application/json": { schema: z.object({ requestId: z.uuid() }).strict() } }, required: true },
	},
	responses: reportResult,
})
export const cancelReportRoute = createRoute({
	method: "post",
	path: "/reports/{reportId}/cancel",
	operationId: "cancelAnalysisReport",
	tags: ["Analysis"],
	...access.agent(AgentPermission.AnalysisRun),
	request: { params: reportParams },
	responses: reportResult,
})
