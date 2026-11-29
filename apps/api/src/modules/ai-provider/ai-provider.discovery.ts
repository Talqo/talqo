import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { z } from "zod"

import type { AiProviderId, AuthMode } from "./ai-provider.registry.ts"

import { assertHttpBaseUrl } from "./base-url.ts"

export type DiscoveryRequest = {
	signal?: AbortSignal
	authMode: AuthMode
	credentials?: Record<string, string>
	providerId: AiProviderId
	settings: Record<string, string>
}

const MAX_RESPONSE_BYTES = 1_000_000
const DISCOVERY_TIMEOUT_MS = 10_000

export type ModelDiscoveryFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type ModelDiscoveryErrorCode = "unauthorized" | "unreachable" | "rate-limited" | "unsupported" | "provider-error"

export class ModelDiscoveryError extends ApiError {
	readonly code: ModelDiscoveryErrorCode
	constructor(code: ModelDiscoveryErrorCode, message: string, options?: ErrorOptions) {
		super(discoveryProblem(code).problemCode, discoveryProblem(code).status, message, undefined, options)
		this.code = code
	}
}

function discoveryProblem(code: ModelDiscoveryErrorCode) {
	switch (code) {
		case "unauthorized":
			return { problemCode: PROBLEM_CODES.PROVIDER_CREDENTIALS_REJECTED, status: HTTP_STATUS.BAD_REQUEST } as const
		case "rate-limited":
			return { problemCode: PROBLEM_CODES.PROVIDER_RATE_LIMITED, status: HTTP_STATUS.TOO_MANY_REQUESTS } as const
		case "unreachable":
			return { problemCode: PROBLEM_CODES.PROVIDER_UNREACHABLE, status: HTTP_STATUS.BAD_GATEWAY } as const
		case "unsupported":
			return {
				problemCode: PROBLEM_CODES.MODEL_DISCOVERY_UNSUPPORTED,
				status: HTTP_STATUS.BAD_GATEWAY,
			} as const
		case "provider-error":
			return { problemCode: PROBLEM_CODES.PROVIDER_ERROR, status: HTTP_STATUS.BAD_GATEWAY } as const
		default: {
			const exhausted: never = code
			throw new Error(`Unsupported model discovery error code: ${String(exhausted)}`)
		}
	}
}

const openAiResponseSchema = z.object({ data: z.array(z.object({ id: z.string() })) })
const googleResponseSchema = z.object({ models: z.array(z.object({ name: z.string() })) })

function modelsUrl(baseURL: string): string {
	return `${baseURL.replace(/\/$/, "")}/models`
}

function assertDiscoveryStatus(response: Response): void {
	if (response.status === HTTP_STATUS.UNAUTHORIZED || response.status === HTTP_STATUS.FORBIDDEN) {
		throw new ModelDiscoveryError("unauthorized", "Provider rejected the configured credentials")
	}
	if (response.status === HTTP_STATUS.TOO_MANY_REQUESTS) {
		throw new ModelDiscoveryError("rate-limited", "Provider rate limit reached")
	}
	if (!response.ok) throw new ModelDiscoveryError("provider-error", "Provider model discovery failed")
}

async function readBoundedBody(body: ReadableStream<Uint8Array>): Promise<Array<Uint8Array>> {
	let bytes = 0
	const chunks: Array<Uint8Array> = []
	const reader = body.getReader()
	while (true) {
		const { done, value } = await reader.read()
		if (done) break
		bytes += value.byteLength
		if (bytes > MAX_RESPONSE_BYTES) {
			reader.cancel().catch(() => undefined)
			throw new ModelDiscoveryError("provider-error", "Provider response is too large")
		}
		chunks.push(value)
	}
	return chunks
}

function parseResponseBody(chunks: Array<Uint8Array>): unknown {
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
	} catch {
		throw new ModelDiscoveryError("provider-error", "Provider returned an invalid model list")
	}
}

async function readResponseBody(response: Response): Promise<unknown> {
	const contentLength = Number(response.headers.get("content-length") ?? 0)
	if (contentLength > MAX_RESPONSE_BYTES)
		throw new ModelDiscoveryError("provider-error", "Provider response is too large")

	const chunks = response.body ? await readBoundedBody(response.body) : []
	return parseResponseBody(chunks)
}

async function fetchJson(
	url: string,
	headers: Record<string, string>,
	fetcher: ModelDiscoveryFetch,
	signal?: AbortSignal,
): Promise<unknown> {
	let response: Response
	try {
		response = await fetcher(url, {
			headers,
			redirect: "manual",
			signal: signal ?? AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
		})
	} catch {
		throw new ModelDiscoveryError("unreachable", "Provider could not be reached")
	}
	assertDiscoveryStatus(response)
	return readResponseBody(response)
}

const PROVIDER_BASE_URLS: Record<AiProviderId, { defaultUrl?: string; overridable: boolean }> = {
	openai: { defaultUrl: "https://api.openai.com/v1", overridable: false },
	anthropic: { defaultUrl: "https://api.anthropic.com/v1", overridable: false },
	mistral: { defaultUrl: "https://api.mistral.ai/v1", overridable: true },
	google: { overridable: true },
	azure: { overridable: true },
	"amazon-bedrock": { overridable: true },
	"openai-compatible": { overridable: true },
}

function providerBaseUrl(providerId: AiProviderId, settings: Record<string, string>): string | undefined {
	const provider = PROVIDER_BASE_URLS[providerId]
	return provider.overridable ? (settings.baseURL ?? provider.defaultUrl) : provider.defaultUrl
}

function assertDiscoverySupported(input: DiscoveryRequest): void {
	if (
		input.authMode === "deployment-identity" ||
		input.providerId === "azure" ||
		input.providerId === "amazon-bedrock"
	) {
		throw new ModelDiscoveryError("unsupported", "Model discovery is not supported for this provider configuration")
	}
}

function requireApiKey(input: DiscoveryRequest): string {
	const apiKey = input.credentials?.apiKey
	if (!apiKey) throw new ModelDiscoveryError("unauthorized", "Provider credentials are required")
	return apiKey
}

function requireDiscoveryBaseUrl(input: DiscoveryRequest): string {
	const baseURL = providerBaseUrl(input.providerId, input.settings)
	if (!baseURL) throw new ModelDiscoveryError("provider-error", "Provider base URL is required")
	try {
		assertHttpBaseUrl(baseURL)
	} catch {
		throw new ModelDiscoveryError("provider-error", "Provider base URL must use HTTP or HTTPS")
	}
	return baseURL
}

function discoveryHeaders(providerId: AiProviderId, apiKey: string): Record<string, string> {
	return providerId === "anthropic"
		? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
		: { Authorization: `Bearer ${apiKey}` }
}

async function discoverGoogleModels(
	apiKey: string,
	fetcher: ModelDiscoveryFetch,
	signal?: AbortSignal,
): Promise<Array<string>> {
	const response = await fetchJson(
		"https://generativelanguage.googleapis.com/v1beta/models",
		{ "x-goog-api-key": apiKey },
		fetcher,
		signal,
	)
	return googleResponseSchema.parse(response).models.map(({ name }) => name.replace(/^models\//, ""))
}

export async function discoverModels(
	input: DiscoveryRequest,
	fetcher: ModelDiscoveryFetch = fetch,
): Promise<Array<string>> {
	assertDiscoverySupported(input)
	const apiKey = requireApiKey(input)
	if (input.providerId === "google") return discoverGoogleModels(apiKey, fetcher, input.signal)

	const baseURL = requireDiscoveryBaseUrl(input)
	const response = await fetchJson(
		modelsUrl(baseURL),
		discoveryHeaders(input.providerId, apiKey),
		fetcher,
		input.signal,
	)
	return openAiResponseSchema.parse(response).data.map(({ id }) => id)
}

export type ReasoningCapabilities = { support: "supported" | "unsupported" | "unknown"; levels: Array<string> }
const capabilitySchema = z.object({ supported: z.boolean() })
const effortSchema = z.object({ supported: z.boolean() }).catchall(capabilitySchema.nullable())
const anthropicModelSchema = z.object({
	capabilities: z
		.object({
			effort: effortSchema.nullish(),
			thinking: capabilitySchema.nullish(),
		})
		.nullish(),
})

export async function discoverReasoning(
	input: DiscoveryRequest & { modelId: string },
	fetcher: ModelDiscoveryFetch = fetch,
): Promise<ReasoningCapabilities> {
	if (input.providerId !== "anthropic") return { support: "unknown", levels: [] }
	const response = await fetchJson(
		`https://api.anthropic.com/v1/models/${encodeURIComponent(input.modelId)}`,
		discoveryHeaders(input.providerId, requireApiKey(input)),
		fetcher,
		input.signal,
	)
	const { capabilities } = anthropicModelSchema.parse(response)
	const effort = capabilities?.effort
	if (effort) {
		return {
			support: effort.supported ? "supported" : "unsupported",
			levels: Object.entries(effort).flatMap(([level, capability]) =>
				capability && typeof capability === "object" && capability.supported ? [level] : [],
			),
		}
	}
	return { support: capabilities?.thinking?.supported === false ? "unsupported" : "unknown", levels: [] }
}
