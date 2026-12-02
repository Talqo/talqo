import { describe, expect, it } from "bun:test"

import type { StoredConnection } from "./ai-provider.types.ts"

import { validateConnection } from "./ai-provider.configuration.ts"

const input = {
	name: "Provider",
	providerId: "openai-compatible" as const,
	authMode: "static" as const,
	settings: { baseURL: "https://example.test/v1" },
	credentials: { apiKey: "secret" },
	concurrencyLimit: 10,
}

describe("provider connection validation", () => {
	it("requires provider settings and rejects unsupported authentication", () => {
		expect(() => validateConnection({ ...input, providerId: "azure", settings: {} })).toThrow("baseURL")
		expect(() =>
			validateConnection({
				...input,
				providerId: "openai",
				settings: {},
				authMode: "deployment-identity",
				credentials: undefined,
			}),
		).toThrow("authentication")
		expect(() => validateConnection({ ...input, credentials: { apiKey: " " } })).toThrow("incomplete")
		expect(() =>
			validateConnection({
				...input,
				providerId: "amazon-bedrock",
				settings: { region: " " },
				credentials: { accessKeyId: "id", secretAccessKey: "secret" },
			}),
		).toThrow("region")
		expect(() =>
			validateConnection({
				...input,
				providerId: "amazon-bedrock",
				settings: { region: "us-east-1" },
				credentials: { accessKeyId: "id", secretAccessKey: "secret" },
			}),
		).not.toThrow()
	})
	it("accepts deployment identity without static credentials and rejects mixed authentication", () => {
		const azure = {
			...input,
			providerId: "azure" as const,
			authMode: "deployment-identity" as const,
			credentials: undefined,
		}
		expect(() => validateConnection(azure)).not.toThrow()
		expect(() => validateConnection({ ...azure, credentials: { apiKey: "secret" } })).toThrow("does not accept")
	})
	it("allows stored credentials only in the same authentication context and fixes provider type", () => {
		const stored: StoredConnection = {
			...input,
			id: "connection",
			revision: 1,
			credentials: { version: 1, nonce: "nonce", ciphertext: "ciphertext", tag: "tag" },
		}
		const draft = { ...input, credentials: undefined }
		expect(() => validateConnection(draft, stored)).not.toThrow()
		expect(() => validateConnection({ ...draft, settings: { baseURL: "https://other.test" } }, stored)).toThrow(
			"Credentials",
		)
		expect(() => validateConnection(draft, { ...stored, authMode: "deployment-identity" })).toThrow("Credentials")
		expect(() => validateConnection({ ...draft, providerId: "azure" }, stored)).toThrow("cannot be changed")
	})
	it.each([-1, 0.5, Infinity, Number.NaN, 2_147_483_648])("rejects invalid concurrency %s", (concurrencyLimit) => {
		expect(() => validateConnection({ ...input, concurrencyLimit })).toThrow("Request limit")
	})
	it.each([0, 10, 2_147_483_647])("accepts concurrency %s", (concurrencyLimit) => {
		expect(() => validateConnection({ ...input, concurrencyLimit })).not.toThrow()
	})
	it("requires complete credentials and refuses unsupported fields and unsafe endpoints", () => {
		expect(() => validateConnection({ ...input, credentials: undefined })).toThrow("Credentials")
		expect(() => validateConnection({ ...input, credentials: { unknown: "value" } })).toThrow("Unsupported")
		expect(() => validateConnection({ ...input, settings: { baseURL: "file:///secret" } })).toThrow()
		expect(() =>
			validateConnection({ ...input, settings: { baseURL: input.settings.baseURL, unknown: "value" } }),
		).toThrow()
	})
})
