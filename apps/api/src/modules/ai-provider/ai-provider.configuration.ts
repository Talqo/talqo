import { sameStringRecord } from "@talqo/shared"

import type { CreateConnectionInput } from "./ai-provider.contract.ts"
import type { StoredConnection } from "./ai-provider.types.ts"

import { getProviderDefinition, MAX_CONCURRENCY_LIMIT, type ProviderDefinition } from "./ai-provider.registry.ts"
import { assertHttpBaseUrl } from "./base-url.ts"

function validateSettings(input: CreateConnectionInput, definition: ProviderDefinition) {
	for (const key of Object.keys(input.settings)) {
		if (!definition.settingFields.some((field) => field === key)) throw new Error("Unsupported connection setting")
	}
	for (const field of definition.requiredSettingFields) {
		if (!input.settings[field]?.trim()) throw new Error(`Required connection setting: ${field}`)
	}
	if (input.settings.baseURL) assertHttpBaseUrl(input.settings.baseURL)
}

function validateLimit(limit: number) {
	if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_CONCURRENCY_LIMIT) {
		throw new Error("Request limit must be a whole number between 0 and 2147483647")
	}
}

function validateCredentialFields(credentials: Record<string, string>, definition: ProviderDefinition) {
	for (const key of Object.keys(credentials)) {
		if (!definition.credentialFields.some((field) => field === key)) throw new Error("Unsupported credential field")
	}
	for (const field of definition.requiredCredentialFields) {
		if (!credentials[field]?.trim()) throw new Error("Provider credentials are incomplete")
	}
}

function validateStoredCredentials(input: CreateConnectionInput, existing?: StoredConnection) {
	if (
		!existing?.credentials ||
		existing.authMode !== input.authMode ||
		!sameStringRecord(existing.settings, input.settings)
	) {
		throw new Error("Credentials are required for this connection")
	}
}

function validateCredentials(
	input: CreateConnectionInput,
	definition: ProviderDefinition,
	existing?: StoredConnection,
) {
	if (input.authMode === "deployment-identity") {
		if (input.credentials) throw new Error("Deployment identity does not accept saved credentials")
		return
	}
	if (input.credentials) validateCredentialFields(input.credentials, definition)
	else validateStoredCredentials(input, existing)
}

export function validateConnection(input: CreateConnectionInput, existing?: StoredConnection): void {
	const definition = getProviderDefinition(input.providerId)
	if (existing && existing.providerId !== input.providerId) throw new Error("Provider type cannot be changed")
	if (!definition.authModes.includes(input.authMode)) throw new Error("Unsupported authentication method")
	validateSettings(input, definition)
	validateLimit(input.concurrencyLimit)
	validateCredentials(input, definition, existing)
}
