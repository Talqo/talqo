import type { CredentialEnvelope } from "@/lib/credential-vault.ts"
import type { OAuthClientInformation, OAuthClientProvider, OAuthTokens } from "@ai-sdk/mcp"

import type { McpOAuthPending, McpServerRow } from "./mcp.schema.ts"

import * as repo from "./mcp.repository.ts"

type Vault = {
	decrypt: <T>(envelope: CredentialEnvelope, context: Record<string, unknown>) => T
	encrypt: (payload: unknown, context: Record<string, unknown>) => CredentialEnvelope
}

type Mode = "background" | "callback" | "interactive"

const PLACEHOLDER_REDIRECT = "http://localhost/oauth/callback"

export function hasStoredClientInformation(row: McpServerRow): boolean {
	return row.oauthClientId !== null || row.oauthClientInfo !== null
}

export function oauthPendingOf(vault: Vault, row: McpServerRow): McpOAuthPending | undefined {
	return decryptFrom<McpOAuthPending>(vault, row, row.oauthPending, "oauth-pending")
}

function decryptFrom<T>(
	vault: Vault,
	row: McpServerRow,
	envelope: CredentialEnvelope | null | undefined,
	purpose: string,
): T | undefined {
	if (!envelope) return undefined
	try {
		return vault.decrypt<T>(envelope, { purpose, serverId: row.id })
	} catch {
		return undefined
	}
}

function clientInformationOf(vault: Vault, row: McpServerRow): OAuthClientInformation | undefined {
	if (row.oauthClientId !== null) {
		const secret = decryptFrom<string>(vault, row, row.oauthClientSecret, "oauth-client-secret")
		return {
			client_id: row.oauthClientId,
			...(secret !== undefined && { client_secret: secret }),
			...(row.oauthIssuer !== null && { issuer: row.oauthIssuer }),
		}
	}
	return decryptFrom<OAuthClientInformation>(vault, row, row.oauthClientInfo, "oauth-client-info")
}

/**
 * Bridges the SDK OAuth flow to the stored connection row. The configuration
 * generation captured here stops late writes after an edit or disconnect.
 */
export function createOAuthProvider(context: {
	captured?: { authorizationUrl?: URL }
	mode: Mode
	pending?: McpOAuthPending
	redirectUri: string
	row: McpServerRow
	state?: string
	vault: Vault
}): OAuthClientProvider {
	const { pending, row, vault } = context
	const generation = row.oauthConfigGeneration
	const encrypt = (value: unknown, purpose: string) => vault.encrypt(value, { purpose, serverId: row.id })

	async function updatePending(patch: Partial<McpOAuthPending>): Promise<void> {
		const fresh = await repo.find(row.id)
		const current = fresh ? oauthPendingOf(vault, fresh) : undefined
		if (!current) return
		await repo.updateOAuth(row.id, generation, {
			oauthPending: encrypt({ ...current, ...patch }, "oauth-pending"),
		})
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
		authorizationServerInformation: () => pending?.serverInfo ?? row.oauthServerInfo ?? undefined,
		async clientInformation() {
			const fresh = await repo.find(row.id)
			return fresh ? clientInformationOf(vault, fresh) : undefined
		},
		async codeVerifier() {
			if (!pending?.verifier) throw new Error("OAuth code verifier is unavailable")
			return pending.verifier
		},
		async invalidateCredentials(scope, invalidateContext) {
			if (scope === "verifier") return
			const fresh = await repo.find(row.id)
			if (fresh?.oauthConfigGeneration !== generation) return
			if (scope === "tokens") {
				const stored = decryptFrom<OAuthTokens>(vault, fresh, fresh.oauthTokens, "oauth-tokens")
				const current = invalidateContext?.tokens
				// A racing refresh already rotated the tokens; keep the newer ones.
				if (
					stored &&
					current &&
					(stored.access_token !== current.access_token || stored.refresh_token !== current.refresh_token)
				)
					return
				await repo.updateOAuth(row.id, generation, { oauthTokens: null })
				return
			}
			await repo.updateOAuth(row.id, generation, {
				oauthClientInfo: fresh.oauthClientId !== null ? fresh.oauthClientInfo : null,
				oauthServerInfo: scope === "all" ? null : fresh.oauthServerInfo,
				oauthTokens: null,
			})
		},
		isClientInformationDynamicallyRegistered: () => row.oauthClientId === null && row.oauthClientInfo !== null,
		async redirectToAuthorization(authorizationUrl: URL) {
			if (context.mode === "interactive" && context.captured) {
				context.captured.authorizationUrl = authorizationUrl
				return
			}
			throw new Error("OAuth authorization requires operator interaction")
		},
		async saveAuthorizationServerInformation(info) {
			if (context.mode !== "interactive") return
			await updatePending({
				serverInfo: {
					authorizationServerUrl: info.authorizationServerUrl,
					issuer: info.issuer,
					tokenEndpoint: info.tokenEndpoint,
				},
			})
		},
		async saveClientInformation(info) {
			if (context.mode !== "interactive") throw new Error("OAuth client registration requires operator interaction")
			const patch: Partial<McpServerRow> = {
				oauthClientInfo: encrypt(info, "oauth-client-info"),
			}
			if (info.authorization_server && info.token_endpoint) {
				patch.oauthServerInfo = {
					authorizationServerUrl: info.authorization_server,
					issuer: info.issuer,
					tokenEndpoint: info.token_endpoint,
				}
			}
			await repo.updateOAuth(row.id, generation, patch)
		},
		async saveCodeVerifier(codeVerifier: string) {
			if (context.mode !== "interactive") return
			await updatePending({ verifier: codeVerifier })
		},
		async saveState() {},
		async saveTokens(tokens: OAuthTokens) {
			const patch: Partial<McpServerRow> = {
				oauthTokens: encrypt(tokens, "oauth-tokens"),
			}
			if (tokens.authorization_server && tokens.token_endpoint) {
				patch.oauthServerInfo = {
					authorizationServerUrl: tokens.authorization_server,
					issuer: tokens.issuer,
					tokenEndpoint: tokens.token_endpoint,
				}
			}
			await repo.updateOAuth(row.id, generation, patch)
		},
		async state() {
			return context.state ?? ""
		},
		storedState: () => context.state,
		async tokens() {
			const fresh = await repo.find(row.id)
			return fresh ? decryptFrom<OAuthTokens>(vault, fresh, fresh.oauthTokens, "oauth-tokens") : undefined
		},
	}
}

export function createBackgroundProvider(row: McpServerRow, vault: Vault): OAuthClientProvider {
	return createOAuthProvider({ mode: "background", redirectUri: PLACEHOLDER_REDIRECT, row, vault })
}
