import {
	createConnection,
	getConfiguration,
	listConnections,
	saveConfiguration,
	updateConnection,
} from "./ai-provider.service.ts"

export async function seed(): Promise<void> {
	const baseURL = Bun.env.TALQO_SEED_AI_BASE_URL?.trim()
	const apiKey = Bun.env.TALQO_SEED_AI_API_KEY?.trim()
	const textModel = Bun.env.TALQO_SEED_TEXT_MODEL?.trim()
	const embeddingModel = Bun.env.TALQO_SEED_EMBEDDING_MODEL?.trim()
	if (![baseURL, apiKey, textModel, embeddingModel].some(Boolean)) return
	if (!baseURL || !apiKey || !textModel || !embeddingModel)
		throw new Error("Seed AI provider configuration is incomplete; set all TALQO_SEED_AI_* variables")
	const existing = (await listConnections()).find((connection) => connection.name === "Seed provider")
	const input = {
		name: "Seed provider",
		providerId: "openai-compatible" as const,
		authMode: "static" as const,
		settings: { baseURL },
		credentials: { apiKey },
		concurrencyLimit: 10,
	}
	const connection = existing
		? await updateConnection(existing.id, { ...input, expectedRevision: existing.revision })
		: await createConnection(input)
	const configuration = await getConfiguration()
	await saveConfiguration({
		expectedRevision: configuration.revision,
		text: { connectionId: connection.id, modelId: textModel, reasoningEffort: null },
		embedding: { connectionId: connection.id, modelId: embeddingModel, reasoningEffort: null },
		smallText: null,
	})
}
