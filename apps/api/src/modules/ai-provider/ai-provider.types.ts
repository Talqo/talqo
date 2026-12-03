import type { CredentialEnvelope } from "@/lib/credential-vault.ts"

import type { AiProviderId, AuthMode } from "./ai-provider.registry.ts"

export type StoredConnection = {
	id: string
	name: string
	providerId: AiProviderId
	authMode: AuthMode
	settings: Record<string, string>
	credentials: CredentialEnvelope | null
	concurrencyLimit: number
	revision: number
}

export type ModelSelection = {
	connectionId: string
	modelId: string
	reasoningEffort: string | null
}

export type StoredConfiguration = {
	revision: number
	text: ModelSelection | null
	embedding: ModelSelection | null
	smallText: ModelSelection | null
}
