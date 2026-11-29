import { HTTP_STATUS } from "@/http/status.ts"
import { annotator } from "@/http/wide-event.ts"
import { OpenAPIHono } from "@hono/zod-openapi"

import * as contract from "./ai-provider.contract.ts"
import * as service from "./ai-provider.service.ts"

export const aiProviderRoutes = new OpenAPIHono()
	.openapi(contract.listAiProvidersRoute, async (c) =>
		c.json(contract.providerMetadataResponseSchema.parse({ providers: await service.getProviders() }), HTTP_STATUS.OK),
	)
	.openapi(contract.listAiProviderConnectionsRoute, async (c) =>
		c.json({ connections: await service.listConnections() }, HTTP_STATUS.OK),
	)
	.openapi(contract.createAiProviderConnectionRoute, async (c) =>
		c.json(await service.createConnection(c.req.valid("json")), HTTP_STATUS.OK),
	)
	.openapi(contract.updateAiProviderConnectionRoute, async (c) =>
		c.json(await service.updateConnection(c.req.valid("param").connectionId, c.req.valid("json")), HTTP_STATUS.OK),
	)
	.openapi(contract.deleteAiProviderConnectionRoute, async (c) =>
		c.json(
			await service.removeConnection(c.req.valid("param").connectionId, c.req.valid("json").expectedRevision),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.getAiProviderConfigurationRoute, async (c) =>
		c.json(contract.configurationResponseSchema.parse(await service.getConfiguration()), HTTP_STATUS.OK),
	)
	.openapi(contract.saveAiProviderConfigurationRoute, async (c) =>
		c.json(
			contract.configurationResponseSchema.parse(await service.saveConfiguration(c.req.valid("json"), annotator(c))),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.discoverAiProviderModelsRoute, async (c) =>
		c.json(await service.discoverModels(c.req.valid("param")), HTTP_STATUS.OK),
	)
	.openapi(contract.discoverAiProviderReasoningRoute, async (c) =>
		c.json(
			await service.discoverReasoning(c.req.valid("param").connectionId, c.req.valid("json").modelId),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.testAiProviderConfigurationRoute, async (c) =>
		c.json(await service.testConfiguration(c.req.valid("json"), c.req.raw.signal), HTTP_STATUS.OK),
	)
