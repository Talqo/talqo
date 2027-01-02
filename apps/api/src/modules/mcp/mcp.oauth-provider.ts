import type { createCredentialVault, CredentialEnvelope } from "@/lib/credential-vault.ts"
import type { OAuthClientInformation, OAuthClientProvider, OAuthTokens } from "@ai-sdk/mcp"

import type { McpOAuthPending, McpServerRow } from "./mcp.schema.ts"

import * as repo from "./mcp.repository.ts"

type Vault = ReturnType<typeof createCredentialVault>
type McpOAuthPurpose = "oauth-client-info" | "oauth-pending" | "oauth-tokens"

const PLACEHOLDER_REDIRECT = "http://localhost/oauth/callback"

function formEncode(value: string): string {
	return new URLSearchParams({ value }).toString().slice("value=".length)
}

export function oauthPendingOf(vault: Vault, row: McpServerRow): McpOAuthPending | undefined {
	return decryptFrom<McpOAuthPending>(vault, row, row.oauthPending, "oauth-pending")
}

export function oauthClientInformationOf(vault: Vault, row: McpServerRow): OAuthClientInformation | undefined {
	return decryptFrom<OAuthClientInformation>(vault, row, row.oauthClientInfo, "oauth-client-info")
}

function decryptFrom<T>(
	vault: Vault,
	row: McpServerRow,
	envelope: CredentialEnvelope | null | undefined,
	purpose: McpOAuthPurpose,
): T | undefined {
	if (!envelope) return undefined
	try {
		return vault.decrypt<T>(envelope, { purpose, serverId: row.id })
	} catch {
		return undefined
	}
}

/** A racing refresh already rotated the tokens; keep the newer ones. */
async function clearStoredTokens(
	vault: Vault,
	row: McpServerRow,
	failedTokens: OAuthTokens | undefined,
): Promise<void> {
	const stored = decryptFrom<OAuthTokens>(vault, row, row.oauthTokens, "oauth-tokens")
	const rotated =
		stored &&
		failedTokens &&
		(stored.access_token !== failedTokens.access_token || stored.refresh_token !== failedTokens.refresh_token)
	if (!rotated)
		await repo.updateOAuth(row.id, { oauthTokens: null }, row.oauthConfigGeneration, { oauthTokens: row.oauthTokens })
}

async function invalidateStoredCredentials(
	vault: Vault,
	row: McpServerRow,
	scope: string,
	tokens: OAuthTokens | undefined,
): Promise<void> {
	const fresh = await repo.find(row.id)
	if (fresh?.oauthConfigGeneration !== row.oauthConfigGeneration) return
	if (scope === "tokens") {
		await clearStoredTokens(vault, fresh, tokens)
		return
	}
	await repo.updateOAuth(row.id, { oauthClientInfo: null, oauthTokens: null }, row.oauthConfigGeneration, {
		oauthTokens: fresh.oauthTokens,
	})
}

/**
 * Bridges the SDK OAuth flow to the stored connection row. The configuration
 * generation captured here stops late writes after an edit or deletion.
 */
export function createOAuthProvider(context: {
	captured?: { authorizationUrl?: URL }
	pending?: McpOAuthPending
	redirectUri: string
	row: McpServerRow
	vault: Vault
}): OAuthClientProvider {
	const { pending, row, vault } = context
	const generation = row.oauthConfigGeneration
	const encrypt = (value: unknown, purpose: McpOAuthPurpose) => vault.encrypt(value, { purpose, serverId: row.id })

	async function storedClientInformation(): Promise<OAuthClientInformation | undefined> {
		if (pending) return pending.clientInformation
		const fresh = await repo.find(row.id)
		return fresh ? oauthClientInformationOf(vault, fresh) : undefined
	}

	async function updatePending(patch: Partial<McpOAuthPending>): Promise<void> {
		if (!pending) return
		Object.assign(pending, patch)
		if (context.captured)
			await repo.updateOAuth(row.id, { oauthPending: encrypt(pending, "oauth-pending") }, generation)
	}

	return {
		get clientMetadata() {
			return {
				client_name: "Talqo",
				grant_types: ["authorization_code", "refresh_token"],
				redirect_uris: [context.redirectUri],
				response_types: ["code"],
			}
		},
		get redirectUrl() {
			return context.redirectUri
		},
		clientInformation: storedClientInformation,
		// Mirror the SDK's method selection, except that an issued secret is always sent: an AS may
		// advertise only "none" yet require the secret it issued at registration.
		async addClientAuthentication(headers, params, _url, metadata) {
			const info = await storedClientInformation()
			if (!info) return
			if (info.client_secret && metadata?.token_endpoint_auth_methods_supported?.includes("client_secret_basic")) {
				headers.set("Authorization", `Basic ${btoa(`${formEncode(info.client_id)}:${formEncode(info.client_secret)}`)}`)
				return
			}
			params.set("client_id", info.client_id)
			if (info.client_secret) params.set("client_secret", info.client_secret)
		},
		async codeVerifier() {
			if (!pending?.verifier) throw new Error("OAuth code verifier is unavailable")
			return pending.verifier
		},
		async invalidateCredentials(scope, invalidateContext) {
			if (pending || scope === "verifier") return
			await invalidateStoredCredentials(vault, row, scope, invalidateContext?.tokens)
		},
		isClientInformationDynamicallyRegistered: () =>
			pending ? pending.clientInformation !== undefined : row.oauthClientInfo !== null,
		async redirectToAuthorization(authorizationUrl: URL) {
			if (context.captured) {
				context.captured.authorizationUrl = authorizationUrl
				return
			}
			throw new Error("OAuth authorization requires operator interaction")
		},
		async saveClientInformation(info) {
			if (!context.captured) throw new Error("OAuth client registration requires operator interaction")
			await updatePending({ clientInformation: info })
		},
		async saveCodeVerifier(codeVerifier: string) {
			if (!context.captured) return
			await updatePending({ verifier: codeVerifier })
		},
		async saveTokens(tokens: OAuthTokens) {
			if (pending) {
				pending.tokens = tokens
				return
			}
			await repo.updateOAuth(row.id, { oauthTokens: encrypt(tokens, "oauth-tokens") }, generation)
		},
		state() {
			return pending?.state ?? ""
		},
		storedState() {
			return pending?.state
		},
		async tokens() {
			if (pending) return pending.tokens
			const fresh = await repo.find(row.id)
			return fresh ? decryptFrom<OAuthTokens>(vault, fresh, fresh.oauthTokens, "oauth-tokens") : undefined
		},
	}
}

export function createBackgroundProvider(row: McpServerRow, vault: Vault): OAuthClientProvider {
	return createOAuthProvider({ redirectUri: PLACEHOLDER_REDIRECT, row, vault })
}
