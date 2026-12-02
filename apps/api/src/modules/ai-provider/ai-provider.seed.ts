import { ensureConnection, getConfiguration, saveConfiguration } from "./ai-provider.service.ts"

const SEED_CONNECTION_ID = "22222222-2222-4222-8222-222222222222"

export async function seed(): Promise<void> {
	const baseURL = Bun.env.TALQO_SEED_AI_BASE_URL?.trim()
	const apiKey = Bun.env.TALQO_SEED_AI_API_KEY?.trim()
	const textModel = Bun.env.TALQO_SEED_TEXT_MODEL?.trim()
	const embeddingModel = Bun.env.TALQO_SEED_EMBEDDING_MODEL?.trim()
	if (![baseURL, apiKey, textModel, embeddingModel].some(Boolean)) return
	if (!baseURL || !apiKey || !textModel || !embeddingModel)
		throw new Error("Seed AI provider configuration is incomplete; set all TALQO_SEED_AI_* variables")
	const connection = await ensureConnection(
		{
			name: "Production",
			providerId: "openai-compatible" as const,
			authMode: "static" as const,
			settings: { baseURL },
			credentials: { apiKey },
			concurrencyLimit: 10,
		},
		SEED_CONNECTION_ID,
	)
	const configuration = await getConfiguration()
	await saveConfiguration({
		expectedRevision: configuration.revision,
		text: { connectionId: connection.id, modelId: textModel, reasoningEffort: null },
		embedding: { connectionId: connection.id, modelId: embeddingModel, reasoningEffort: null },
		smallText: null,
	})
}
