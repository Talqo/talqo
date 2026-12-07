import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"

import { requireAccessPolicy } from "@/http/access.ts"
import { getHealthRoute } from "@/http/health.contract.ts"
import { rejectMalformedJson, rejectOversizedBody } from "@/http/json-body.ts"
import { ApiError, PROBLEM_CODES, problemDetailsSchema, problemResponse } from "@/http/problem.ts"
import { API_PREFIX } from "@/http/route-match.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { annotate, wideEvents } from "@/http/wide-event.ts"
import { agentRoutes } from "@/modules/agent/agent.routes.ts"
import { aiProviderRoutes } from "@/modules/ai-provider/ai-provider.routes.ts"
import { analysisRoutes } from "@/modules/analysis/analysis.routes.ts"
import {
	type ChatBindings,
	conversationOperatorRoutes,
	createConversationRoutes,
} from "@/modules/conversation/conversation.routes.ts"
import { embedConfigRoutes, embedRoutes } from "@/modules/embed/embed.routes.ts"
import { identityRoutes } from "@/modules/identity/identity.routes.ts"
import { knowledgeBaseRoutes } from "@/modules/knowledge-base/knowledge-base.routes.ts"
import { mcpServerRoutes } from "@/modules/mcp/mcp.routes.ts"
import { rolesRoutes } from "@/modules/roles/roles.routes.ts"
import { statsRoutes } from "@/modules/stats/stats.routes.ts"
import { APICallError } from "@ai-sdk/provider"
import { OpenAPIHono } from "@hono/zod-openapi"
import { cors } from "hono/cors"

const CORS_MAX_AGE_SECONDS = 86_400

const MIN_ERROR_STATUS = 400
const MAX_ERROR_STATUS = 599

export const app = new OpenAPIHono<{ Bindings: ChatBindings }>({
	defaultHook: (result, context) => {
		if (!result.success) {
			return problemResponse(context, PROBLEM_CODES.INVALID_REQUEST, HTTP_STATUS.BAD_REQUEST)
		}
		return undefined
	},
})

app.openAPIRegistry.registerComponent("securitySchemes", "SessionCookie", {
	in: "cookie",
	name: "session",
	type: "apiKey",
})
app.openAPIRegistry.registerComponent("securitySchemes", "ChatBearer", {
	type: "http",
	scheme: "bearer",
	bearerFormat: "UUID",
})
app.openAPIRegistry.register("ProblemDetails", problemDetailsSchema)

app.openapi(getHealthRoute, (context) => context.json({ status: "ok" } as const, HTTP_STATUS.OK))
// After /health so liveness probes stay out of the request log.
app.use("*", wideEvents)
app.use("*", rejectOversizedBody)
app.use("*", rejectMalformedJson)
// Ahead of route access policies, so preflights and 401s carry CORS headers. Scoped to the public
// config path: `origin: "*"` forbids credentials, but wider would be a CSRF hole (ADR-0013).
app.use(
	`${API_PREFIX}/embed-config/*`,
	cors({ origin: "*", allowMethods: ["GET", "OPTIONS"], maxAge: CORS_MAX_AGE_SECONDS }),
)
const chatCors = cors({
	origin: "*",
	allowMethods: ["GET", "POST", "OPTIONS"],
	allowHeaders: ["Authorization", "Content-Type"],
	maxAge: CORS_MAX_AGE_SECONDS,
})
app.use(`${API_PREFIX}/chat/*`, (c: Context<{ Bindings: ChatBindings }, string>, next) =>
	c.req.header("upgrade")?.toLowerCase() === "websocket" ? next() : chatCors(c, next),
)
app.use("*", requireAccessPolicy)
const api = new OpenAPIHono<{ Bindings: ChatBindings }>()
api.route("/", aiProviderRoutes)
api.route("/analysis", analysisRoutes)
api.route("/", identityRoutes)
api.route("/", rolesRoutes)
api.route("/agents", agentRoutes)
api.route("/embeds", embedRoutes)
api.route("/embed-config", embedConfigRoutes)
api.route("/chat", createConversationRoutes())
api.route("/stats", statsRoutes)
api.route("/agents", knowledgeBaseRoutes)
api.route("/agents", mcpServerRoutes)
api.route("/conversations", conversationOperatorRoutes)
app.route(API_PREFIX, api)
app.notFound((context) => problemResponse(context, PROBLEM_CODES.ROUTE_NOT_FOUND, HTTP_STATUS.NOT_FOUND))
async function normalizeErrorResponse(response: Response, context: Context): Promise<Response> {
	if (response.status < MIN_ERROR_STATUS || response.status > MAX_ERROR_STATUS) return response

	let parsed: unknown
	try {
		parsed = await response.clone().json()
	} catch {
		parsed = undefined
	}
	const problem = problemDetailsSchema.safeParse(parsed)
	const code = problem.success ? problem.data.code : PROBLEM_CODES.REQUEST_FAILED
	const normalized = problemResponse(context, code, response.status as ContentfulStatusCode)
	for (const [name, value] of response.headers) {
		if (name.toLowerCase() !== "content-type") normalized.headers.append(name, value)
	}
	return normalized
}

function logUnhandledError(error: Error, context: Context): void {
	annotate(context, { "error.type": error.constructor.name })
	if (APICallError.isInstance(error)) {
		console.error("provider.call.failed", {
			message: error.message,
			statusCode: error.statusCode,
			url: error.url,
			isRetryable: error.isRetryable,
		})
	} else {
		console.error(error)
	}
}

function apiErrorResponse(error: ApiError, context: Context): Response {
	for (const [name, value] of Object.entries(error.headers ?? {})) context.header(name, value)
	return problemResponse(context, error.problemCode, error.status)
}

function hasResponse(error: Error): error is Error & { getResponse: () => unknown } {
	return "getResponse" in error && typeof error.getResponse === "function"
}

// Response-carrying errors retain their status and headers, but error bodies use our problem contract.
export async function handleError(error: Error, context: Context): Promise<Response> {
	if (error instanceof ApiError) {
		return apiErrorResponse(error, context)
	}
	if (hasResponse(error)) {
		let response: unknown
		try {
			response = error.getResponse()
		} catch (responseError) {
			console.error(responseError)
			return problemResponse(context, PROBLEM_CODES.INTERNAL_SERVER_ERROR, HTTP_STATUS.INTERNAL_SERVER_ERROR)
		}
		if (response instanceof Response) return normalizeErrorResponse(response, context)
	}
	logUnhandledError(error, context)
	return problemResponse(context, PROBLEM_CODES.INTERNAL_SERVER_ERROR, HTTP_STATUS.INTERNAL_SERVER_ERROR)
}

app.onError(handleError)
