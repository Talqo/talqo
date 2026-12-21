import { describe, expect, it } from "bun:test"

import type { AiProviderId, AuthMode } from "./ai-provider.registry.ts"

import { createProviderModel } from "./ai-provider.models.ts"

const credentials = { apiKey: "key", accessKeyId: "access", secretAccessKey: "secret" }

type ModelCase = {
	providerId: AiProviderId
	settings: Record<string, string>
	textProvider: string
	embeddingProvider?: string
}

const modelCases: Array<ModelCase> = [
	{ providerId: "openai", settings: {}, textProvider: "openai.responses", embeddingProvider: "openai.embedding" },
	{ providerId: "anthropic", settings: {}, textProvider: "anthropic.messages" },
	{
		providerId: "google",
		settings: {},
		textProvider: "google.generative-ai",
		embeddingProvider: "google.generative-ai",
	},
	{ providerId: "mistral", settings: {}, textProvider: "mistral.chat", embeddingProvider: "mistral.embedding" },
	{
		providerId: "azure",
		settings: { baseURL: "https://example.openai.azure.com", apiVersion: "2024-06-01" },
		textProvider: "azure.responses",
		embeddingProvider: "azure.embeddings",
	},
	{
		providerId: "amazon-bedrock",
		settings: { region: "eu-central-1" },
		textProvider: "amazon-bedrock",
		embeddingProvider: "amazon-bedrock",
	},
	{
		providerId: "openai-compatible",
		settings: { baseURL: "https://llm.internal/v1" },
		textProvider: "openai-compatible.chat",
		embeddingProvider: "openai-compatible.embedding",
	},
	{
		providerId: "opencode-go",
		settings: {},
		textProvider: "opencode-go.chat",
		embeddingProvider: "opencode-go.embedding",
	},
]

const embeddingCases = modelCases.flatMap((entry) =>
	entry.embeddingProvider ? [{ ...entry, embeddingProvider: entry.embeddingProvider }] : [],
)

const deploymentIdentityCases: Array<{ providerId: AiProviderId; settings: Record<string, string> }> = [
	{ providerId: "azure", settings: { baseURL: "https://example.openai.azure.com" } },
	{ providerId: "amazon-bedrock", settings: { region: "eu-central-1" } },
]

function build(
	providerId: AiProviderId,
	role: "text" | "embedding",
	settings: Record<string, string>,
	authMode: AuthMode = "static",
) {
	const configuration = { providerId, modelId: "model-id", authMode, settings, credentials }
	return role === "text"
		? createProviderModel({ ...configuration, role: "text" })
		: createProviderModel({ ...configuration, role: "embedding" })
}

describe("createProviderModel", () => {
	it.each(modelCases)(
		"$providerId text models use the $textProvider provider",
		({ providerId, settings, textProvider }) => {
			const model = build(providerId, "text", settings)

			expect(model.provider).toBe(textProvider)
			expect(model.modelId).toBe("model-id")
			expect("doGenerate" in model).toBe(true)
		},
	)

	it.each(embeddingCases)(
		"$providerId embedding models use the $embeddingProvider provider",
		({ providerId, settings, embeddingProvider }) => {
			const model = build(providerId, "embedding", settings)

			expect(model.provider).toBe(embeddingProvider)
			expect(model.modelId).toBe("model-id")
			expect("doEmbed" in model).toBe(true)
		},
	)

	it("rejects a role the provider does not offer", () => {
		expect(() => build("anthropic", "embedding", {})).toThrow("anthropic does not support embedding")
	})

	it("requires a base URL for Azure", () => {
		expect(() => build("azure", "text", {})).toThrow("Azure base URL is required")
	})

	it("requires a base URL for OpenAI-compatible endpoints", () => {
		expect(() => build("openai-compatible", "text", {})).toThrow("OpenAI-compatible base URL is required")
	})

	it("rejects a non-HTTP runtime endpoint", () => {
		expect(() => build("openai-compatible", "text", { baseURL: "file:///etc/secrets" })).toThrow(/HTTP or HTTPS/)
	})

	it.each(["provider-session-id", undefined])(
		"identifies Talqo and keeps OpenCode Go session affinity with supplied session %s",
		async (sessionId) => {
			const seen: Array<Request> = []
			const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
				if (input instanceof Request) seen.push(new Request(input, init))
				else seen.push(new Request(String(input), init))
				return Response.json({
					id: "test",
					object: "chat.completion",
					created: 1,
					model: "model-id",
					choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				})
			}) as typeof fetch
			const model = createProviderModel(
				{
					providerId: "opencode-go",
					modelId: "model-id",
					authMode: "static",
					settings: {},
					credentials,
					role: "text",
					sessionId,
				},
				{ defaultAzureCredential: () => ({ getToken: async () => null }) as never, fetch: fetchMock },
			)

			await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] })
			await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "Again" }] }] })

			expect(seen[0]?.url).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions")
			const sentSession = seen[0]?.headers.get("x-opencode-session")
			expect(sessionId === undefined ? /^[a-f0-9-]{36}$/.test(sentSession ?? "") : sentSession === sessionId).toBe(true)
			expect(seen[1]?.headers.get("x-opencode-session")).toBe(sentSession)
			expect(seen[0]?.headers.get("user-agent")).toBe("talqo")
		},
	)

	it.each(deploymentIdentityCases)(
		"builds $providerId models from deployment identity without static credentials",
		({ providerId, settings }) => {
			expect(() =>
				createProviderModel(
					{ providerId, role: "text", modelId: "model-id", authMode: "deployment-identity", settings },
					{ defaultAzureCredential: () => ({ getToken: async () => null }) as never },
				),
			).not.toThrow()
		},
	)
})
