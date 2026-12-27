import { access } from "@/http/access.ts"
import { noContentResponse, payloadTooLargeResponse, problemResponse } from "@/http/openapi.ts"
import { PROBLEM_CODES } from "@/http/problem.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import { createRoute, z } from "@hono/zod-openapi"

import { MCP_SERVER_NAME_MAX_LENGTH } from "./mcp.types.ts"

const SECRET_NAME_MAX_LENGTH = 256
const SECRET_VALUE_MAX_LENGTH = 4096
const MAX_SECRET_ENTRIES = 50
const MAX_ARGS = 50
const ARG_MAX_LENGTH = 1000
const COMMAND_MAX_LENGTH = 512
const OAUTH_CLIENT_ID_MAX_LENGTH = 512
const OAUTH_ISSUER_MAX_LENGTH = 2048

const secretRecordSchema = z
	.record(z.string().min(1).max(SECRET_NAME_MAX_LENGTH), z.string().min(1).max(SECRET_VALUE_MAX_LENGTH))
	.refine((record) => Object.keys(record).length <= MAX_SECRET_ENTRIES, {
		message: `At most ${MAX_SECRET_ENTRIES} entries are allowed`,
	})

const serverNameSchema = z.string().trim().min(1).max(MCP_SERVER_NAME_MAX_LENGTH)
const toolSnapshotSchema = z.object({
	name: z.string(),
	description: z.string(),
	enabled: z.boolean(),
})

const secretNameSchema = z.object({ name: z.string(), hasValue: z.boolean() })

const httpServerSchema = z.strictObject({
	transport: z.literal("http"),
	url: z.url(),
	authMode: z.enum(["none", "headers", "oauth"]),
	headers: secretRecordSchema.optional(),
	oauthClientId: z.string().trim().max(OAUTH_CLIENT_ID_MAX_LENGTH).optional(),
	oauthClientSecret: z.string().min(1).max(SECRET_VALUE_MAX_LENGTH).optional(),
	oauthIssuer: z.string().trim().max(OAUTH_ISSUER_MAX_LENGTH).optional(),
})

const stdioServerSchema = z.strictObject({
	transport: z.literal("stdio"),
	command: z.string().trim().min(1).max(COMMAND_MAX_LENGTH),
	args: z.array(z.string().max(ARG_MAX_LENGTH)).max(MAX_ARGS).optional(),
	env: secretRecordSchema.optional(),
})

const mcpServerInputSchema = z.discriminatedUnion("transport", [httpServerSchema, stdioServerSchema])

const createRequestSchema = z.strictObject({ name: serverNameSchema, server: mcpServerInputSchema })

const updateRequestSchema = z.strictObject({
	name: serverNameSchema,
	/** Removals are explicit names: values stay masked, so omission means preserve. */
	server: z.discriminatedUnion("transport", [
		httpServerSchema.extend({
			deleteHeaders: z.array(z.string().min(1).max(SECRET_NAME_MAX_LENGTH)).max(MAX_SECRET_ENTRIES).optional(),
		}),
		stdioServerSchema.extend({
			deleteEnv: z.array(z.string().min(1).max(SECRET_NAME_MAX_LENGTH)).max(MAX_SECRET_ENTRIES).optional(),
		}),
	]),
	expectedRevision: z.number().int().nonnegative(),
	/** Sends names and flags. The schema and description come from the last probe. */
	tools: z.array(z.strictObject({ enabled: z.boolean(), name: z.string() })).optional(),
})

const serverResponseSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		transport: z.enum(["http", "stdio"]),
		url: z.string().nullable(),
		authMode: z.enum(["none", "headers", "oauth"]).nullable(),
		oauthStatus: z.enum(["connected", "not_connected", "reconnect_required"]).nullable(),
		oauthClientId: z.string().nullable(),
		oauthIssuer: z.string().nullable(),
		hasOAuthClientSecret: z.boolean(),
		command: z.string().nullable(),
		args: z.array(z.string()),
		headers: z.array(secretNameSchema),
		env: z.array(secretNameSchema),
		tools: z.array(toolSnapshotSchema),
		toolCount: z.number().int().nonnegative(),
		isWorking: z.boolean(),
		isDisabled: z.boolean(),
		revision: z.number().int().nonnegative(),
	})
	.openapi("McpServer")

export const serverDetailSchema = z.object({ server: serverResponseSchema })
export const serverListSchema = z.object({ servers: z.array(serverResponseSchema), stdioAllowed: z.boolean() })

const agentParamsSchema = z.object({
	agentId: z.string().openapi({ param: { name: "agentId", in: "path" } }),
})
const serverParamsSchema = z.object({
	agentId: z.string().openapi({ param: { name: "agentId", in: "path" } }),
	serverId: z.string().openapi({ param: { name: "serverId", in: "path" } }),
})

const authRequired = problemResponse([PROBLEM_CODES.AUTHENTICATION_REQUIRED])
const forbidden = problemResponse([PROBLEM_CODES.PERMISSION_DENIED, PROBLEM_CODES.MCP_STDIO_DISABLED])
const notFound = problemResponse([PROBLEM_CODES.AGENT_NOT_FOUND, PROBLEM_CODES.MCP_SERVER_NOT_FOUND])
const serverError = problemResponse([PROBLEM_CODES.INTERNAL_SERVER_ERROR])
const oauthAuthorizeResponseSchema = z.object({
	authorizationUrl: z.string().url(),
	authorizationServerHost: z.string(),
})

const domain = {
	400: problemResponse([
		PROBLEM_CODES.INVALID_REQUEST,
		PROBLEM_CODES.MALFORMED_JSON,
		PROBLEM_CODES.INVALID_MCP_SERVER_URL,
		PROBLEM_CODES.INVALID_MCP_SERVER_NAME,
		PROBLEM_CODES.MCP_OAUTH_FAILED,
	]),
	401: authRequired,
	403: forbidden,
	404: notFound,
	409: problemResponse([PROBLEM_CODES.DUPLICATE_MCP_SERVER_NAME, PROBLEM_CODES.CONFIGURATION_CONFLICT]),
	500: serverError,
}

export const listMcpServersRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentRead),
	method: "get",
	path: "/",
	operationId: "listMcpServers",
	tags: ["MCP"],
	request: { params: agentParamsSchema },
	responses: {
		200: { content: { "application/json": { schema: serverListSchema } }, description: "Connections listed" },
		...domain,
	},
})

export const createMcpServerRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "post",
	path: "/",
	operationId: "createMcpServer",
	tags: ["MCP"],
	request: {
		params: agentParamsSchema,
		body: { required: true, content: { "application/json": { schema: createRequestSchema } } },
	},
	responses: {
		201: { content: { "application/json": { schema: serverDetailSchema } }, description: "Connection created" },
		...domain,
		413: payloadTooLargeResponse,
	},
})

export const getMcpServerRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentRead),
	method: "get",
	path: "/{serverId}",
	operationId: "getMcpServer",
	tags: ["MCP"],
	request: { params: serverParamsSchema },
	responses: {
		200: { content: { "application/json": { schema: serverDetailSchema } }, description: "Connection read" },
		...domain,
	},
})

export const updateMcpServerRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "put",
	path: "/{serverId}",
	operationId: "updateMcpServer",
	tags: ["MCP"],
	request: {
		params: serverParamsSchema,
		body: { required: true, content: { "application/json": { schema: updateRequestSchema } } },
	},
	responses: {
		200: { content: { "application/json": { schema: serverDetailSchema } }, description: "Connection updated" },
		...domain,
		413: payloadTooLargeResponse,
	},
})

export const deleteMcpServerRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "delete",
	path: "/{serverId}",
	operationId: "deleteMcpServer",
	tags: ["MCP"],
	request: { params: serverParamsSchema },
	responses: {
		204: noContentResponse,
		...domain,
	},
})

export const startMcpOAuthRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "post",
	path: "/{serverId}/oauth/authorize",
	operationId: "startMcpOAuth",
	tags: ["MCP"],
	request: { params: serverParamsSchema },
	responses: {
		200: {
			content: { "application/json": { schema: oauthAuthorizeResponseSchema } },
			description: "Authorization started",
		},
		...domain,
	},
})

export const mcpOAuthCallbackRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "get",
	path: "/{serverId}/oauth/callback",
	operationId: "mcpOAuthCallback",
	tags: ["MCP"],
	request: {
		params: serverParamsSchema,
		query: z.object({
			code: z.string().optional(),
			error: z.string().optional(),
			iss: z.string().optional(),
			state: z.string().optional(),
		}),
	},
	responses: {
		302: { description: "Redirected to the agent dashboard" },
		400: problemResponse([PROBLEM_CODES.INVALID_REQUEST]),
		401: authRequired,
		403: forbidden,
		404: notFound,
	},
})

export const disconnectMcpOAuthRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "post",
	path: "/{serverId}/oauth/disconnect",
	operationId: "disconnectMcpOAuth",
	tags: ["MCP"],
	request: { params: serverParamsSchema },
	responses: {
		200: { content: { "application/json": { schema: serverDetailSchema } }, description: "Account disconnected" },
		...domain,
	},
})

// Dedicated enable/disable, mirroring embed: PUT carries the whole configuration, so flipping a
// boolean through it would mean re-sending secrets the operator never sees.
export const setMcpServerDisabledRoute = createRoute({
	...access.agent(roles.AgentPermission.AgentManage),
	method: "post",
	path: "/{serverId}/{action}",
	operationId: "setMcpServerDisabled",
	tags: ["MCP"],
	request: {
		params: z.object({
			agentId: z.string().openapi({ param: { name: "agentId", in: "path" } }),
			serverId: z.string().openapi({ param: { name: "serverId", in: "path" } }),
			action: z.enum(["enable", "disable"]),
		}),
	},
	responses: {
		200: { content: { "application/json": { schema: serverDetailSchema } }, description: "Connection updated" },
		...domain,
	},
})
