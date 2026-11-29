import { access } from "@/http/access.ts"
import { payloadTooLargeResponse, problemResponse } from "@/http/openapi.ts"
import { PROBLEM_CODES } from "@/http/problem.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import { createRoute, z } from "@hono/zod-openapi"

import {
	AI_PROVIDER_IDS,
	AI_PROVIDER_ROLES,
	AUTH_MODES,
	DEFAULT_CONCURRENCY_LIMIT,
	MAX_CONCURRENCY_LIMIT,
} from "./ai-provider.registry.ts"

const SETTING_MAX_LENGTH = 2048
const CREDENTIAL_MAX_LENGTH = 4096
const MAX_FIELDS = 32
const NAME_MAX_LENGTH = 100
const MODEL_MAX_LENGTH = 256
const MAX_REVISION = MAX_CONCURRENCY_LIMIT - 1
const stringRecord = z
	.record(z.string(), z.string().max(SETTING_MAX_LENGTH))
	.refine((value) => Object.keys(value).length <= MAX_FIELDS)
const credentials = z
	.record(z.string(), z.string().max(CREDENTIAL_MAX_LENGTH))
	.refine((value) => Object.keys(value).length <= MAX_FIELDS)
const revision = z.number().int().nonnegative().max(MAX_REVISION)
const connectionFields = {
	name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
	providerId: z.enum(AI_PROVIDER_IDS),
	authMode: z.enum(AUTH_MODES),
	settings: stringRecord,
	concurrencyLimit: z.number().int().nonnegative().max(MAX_CONCURRENCY_LIMIT),
}
const createConnectionSchema = z.strictObject({
	...connectionFields,
	concurrencyLimit: connectionFields.concurrencyLimit.default(DEFAULT_CONCURRENCY_LIMIT),
	credentials: credentials.optional(),
})
const updateConnectionSchema = z.strictObject({
	...connectionFields,
	credentials: credentials.optional(),
	expectedRevision: revision,
})
export type CreateConnectionInput = z.infer<typeof createConnectionSchema>
export type UpdateConnectionInput = z.infer<typeof updateConnectionSchema>

const connectionResponseSchema = z.object({
	...connectionFields,
	id: z.string(),
	revision,
	hasCredentials: z.boolean(),
})
const selectionSchema = z.strictObject({
	connectionId: z.string().min(1).max(NAME_MAX_LENGTH),
	modelId: z.string().trim().min(1).max(MODEL_MAX_LENGTH),
	reasoningEffort: z.string().trim().min(1).max(NAME_MAX_LENGTH).nullable().default(null),
})
const embeddingSelectionSchema = selectionSchema.extend({ reasoningEffort: z.null().default(null) })
const modelDraftSchema = z.strictObject({
	text: selectionSchema,
	embedding: embeddingSelectionSchema,
	smallText: selectionSchema.nullable(),
})
const saveConfigurationRequestSchema = modelDraftSchema.extend({ expectedRevision: revision })
export type SaveConfigurationInput = z.infer<typeof saveConfigurationRequestSchema>
export type ModelDraft = z.infer<typeof modelDraftSchema>
export type DiscoverModelsInput = { connectionId: string }

export const configurationResponseSchema = z.object({
	revision,
	health: z.enum(["unconfigured", "configured", "unusable"]),
	text: selectionSchema.nullable(),
	embedding: embeddingSelectionSchema.nullable(),
	smallText: selectionSchema.nullable(),
})
export const providerMetadataResponseSchema = z.object({
	providers: z.array(
		z.object({
			id: z.enum(AI_PROVIDER_IDS),
			roles: z.array(z.enum(AI_PROVIDER_ROLES)),
			authModes: z.array(z.enum(AUTH_MODES)),
			settingFields: z.array(z.string()),
			requiredSettingFields: z.array(z.string()),
			credentialFields: z.array(z.string()),
			requiredCredentialFields: z.array(z.string()),
			discovery: z.boolean(),
		}),
	),
})
const modelDiscoveryResponseSchema = z.object({ models: z.array(z.string()), revision })
const reasoningResponseSchema = z.object({
	support: z.enum(["supported", "unsupported", "unknown"]),
	levels: z.array(z.string()),
})
const testConfigurationResponseSchema = z.object({
	results: z.array(
		z.object({
			role: z.enum(["text", "embedding", "smallText"]),
			outcome: z.enum(["success", "rejected", "timeout", "cancelled"]),
		}),
	),
})

const common = {
	tags: ["AI Providers"],
	...access.permission(roles.Permission.AiProviderManage),
}
const errors = {
	400: problemResponse([
		PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION,
		PROBLEM_CODES.INVALID_REQUEST,
		PROBLEM_CODES.MALFORMED_JSON,
	]),
	401: problemResponse([PROBLEM_CODES.AUTHENTICATION_REQUIRED]),
	403: problemResponse([PROBLEM_CODES.PASSWORD_CHANGE_REQUIRED, PROBLEM_CODES.PERMISSION_DENIED]),
	409: problemResponse([PROBLEM_CODES.CONFIGURATION_CONFLICT]),
	413: payloadTooLargeResponse,
	429: problemResponse([PROBLEM_CODES.PROVIDER_RATE_LIMITED]),
	500: problemResponse([PROBLEM_CODES.INTERNAL_SERVER_ERROR]),
	502: problemResponse([
		PROBLEM_CODES.MODEL_DISCOVERY_UNSUPPORTED,
		PROBLEM_CODES.PROVIDER_ERROR,
		PROBLEM_CODES.PROVIDER_UNREACHABLE,
	]),
}
const connectionParams = z.object({ connectionId: z.string().min(1).max(NAME_MAX_LENGTH) })
const body = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } }, required: true })
const response = <T extends z.ZodType>(schema: T, description: string) => ({
	content: { "application/json": { schema } },
	description,
})

export const listAiProvidersRoute = createRoute({
	...common,
	method: "get",
	path: "/ai-providers",
	operationId: "listAiProviders",
	responses: { 200: response(providerMetadataResponseSchema, "Supported providers"), ...errors },
})
export const listAiProviderConnectionsRoute = createRoute({
	...common,
	method: "get",
	path: "/ai-provider-connections",
	operationId: "listAiProviderConnections",
	responses: {
		200: response(z.object({ connections: z.array(connectionResponseSchema) }), "Saved provider connections"),
		...errors,
	},
})
export const createAiProviderConnectionRoute = createRoute({
	...common,
	method: "post",
	path: "/ai-provider-connections",
	operationId: "createAiProviderConnection",
	request: { body: body(createConnectionSchema) },
	responses: { 200: response(connectionResponseSchema, "Created provider connection"), ...errors },
})
export const updateAiProviderConnectionRoute = createRoute({
	...common,
	method: "put",
	path: "/ai-provider-connections/{connectionId}",
	operationId: "updateAiProviderConnection",
	request: { params: connectionParams, body: body(updateConnectionSchema) },
	responses: { 200: response(connectionResponseSchema, "Updated provider connection"), ...errors },
})
export const deleteAiProviderConnectionRoute = createRoute({
	...common,
	method: "delete",
	path: "/ai-provider-connections/{connectionId}",
	operationId: "deleteAiProviderConnection",
	request: { params: connectionParams, body: body(z.strictObject({ expectedRevision: revision })) },
	responses: { 200: response(z.object({ deleted: z.literal(true) }), "Removed unused connection"), ...errors },
})
export const getAiProviderConfigurationRoute = createRoute({
	...common,
	method: "get",
	path: "/ai-provider-configuration",
	operationId: "getAiProviderConfiguration",
	responses: { 200: response(configurationResponseSchema, "Model selections"), ...errors },
})
export const saveAiProviderConfigurationRoute = createRoute({
	...common,
	method: "put",
	path: "/ai-provider-configuration",
	operationId: "saveAiProviderConfiguration",
	request: { body: body(saveConfigurationRequestSchema) },
	responses: { 200: response(configurationResponseSchema, "Saved model selections"), ...errors },
})
export const discoverAiProviderModelsRoute = createRoute({
	...common,
	method: "post",
	path: "/ai-provider-connections/{connectionId}/models",
	operationId: "discoverAiProviderModels",
	request: { params: connectionParams },
	responses: { 200: response(modelDiscoveryResponseSchema, "Discovered models"), ...errors },
})
export const discoverAiProviderReasoningRoute = createRoute({
	...common,
	method: "post",
	path: "/ai-provider-connections/{connectionId}/reasoning",
	operationId: "discoverAiProviderReasoning",
	request: {
		params: connectionParams,
		body: body(z.strictObject({ modelId: z.string().trim().min(1).max(MODEL_MAX_LENGTH) })),
	},
	responses: { 200: response(reasoningResponseSchema, "Reasoning capabilities"), ...errors },
})
export const testAiProviderConfigurationRoute = createRoute({
	...common,
	method: "post",
	path: "/ai-provider-configuration/test",
	operationId: "testAiProviderConfiguration",
	request: { body: body(modelDraftSchema) },
	responses: { 200: response(testConfigurationResponseSchema, "Draft inference results"), ...errors },
})
