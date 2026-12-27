import type { Annotate } from "@/http/wide-event.ts"
import type { CredentialSecretMap } from "@/lib/credential-vault.ts"

import { env } from "@/config/env.ts"
import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { createCredentialVault } from "@/lib/credential-vault.ts"
import { generateOpaqueToken } from "@/lib/opaque-token.ts"
import { isForeignKeyViolation, isUniqueViolation } from "@/lib/pg-error.ts"
import { auth } from "@ai-sdk/mcp"

import type { OpenToolsResult } from "./mcp.client.ts"
import type { McpOAuthPending, McpServerPatch, McpServerRow, NewMcpServer } from "./mcp.schema.ts"
import type {
	McpCreateInput,
	McpHttpInput,
	McpOauthStatus,
	McpSecretName,
	McpServerView,
	McpStdioInput,
	McpToolSnapshot,
	McpUpdateInput,
} from "./mcp.types.ts"

import { discoverTools, oauthFetch, openTools as openServerTools } from "./mcp.client.ts"
import {
	createBackgroundProvider,
	createOAuthProvider,
	hasStoredClientInformation,
	oauthPendingOf,
} from "./mcp.oauth-provider.ts"
import * as repo from "./mcp.repository.ts"
import { MCP_SERVER_NAME_MAX_LENGTH } from "./mcp.types.ts"

const KEY_CONTEXT = "talqo:mcp-credentials:v1"
const RESERVED_HEADER_PREFIX = "mcp-"
const URL_SCHEMES = new Set(["http:", "https:"])

const OAUTH_ATTEMPT_TTL_MS = 600_000

class McpServerNotFoundError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.MCP_SERVER_NOT_FOUND, HTTP_STATUS.NOT_FOUND, message, undefined, options)
	}
}
export class DuplicateMcpServerNameError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.DUPLICATE_MCP_SERVER_NAME, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
class UnknownAgentError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_NOT_FOUND, HTTP_STATUS.NOT_FOUND, message, undefined, options)
	}
}
export class RevisionConflictError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.CONFIGURATION_CONFLICT, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
export class InvalidMcpServerError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.INVALID_MCP_SERVER_URL, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
export class InvalidMcpServerNameError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.INVALID_MCP_SERVER_NAME, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
export class McpStdioDisabledError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.MCP_STDIO_DISABLED, HTTP_STATUS.FORBIDDEN, message, undefined, options)
	}
}
class McpOAuthError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.MCP_OAUTH_FAILED, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}

/** The open connection that conversation holds for one generation. */
export type OpenTools = OpenToolsResult & { degradedServers: number }

const vault = createCredentialVault(env.APP_SECRET, KEY_CONTEXT)

async function ownedRow(agentId: string, serverId: string): Promise<McpServerRow> {
	const row = await repo.find(serverId)
	if (row?.agentId !== agentId) throw new McpServerNotFoundError(`Server ${serverId} not found`)
	return row
}

function secretNames(map: Record<string, unknown> | null): Array<McpSecretName> {
	return Object.keys(map ?? {}).map((name) => ({ name, hasValue: true }))
}

function oauthStatusOf(row: McpServerRow): McpOauthStatus | null {
	if (row.authMode !== "oauth") return null
	if (row.oauthTokens !== null) return "connected"
	return row.oauthClientInfo !== null ? "reconnect_required" : "not_connected"
}

function toView(row: McpServerRow): McpServerView {
	return {
		id: row.id,
		name: row.name,
		transport: row.transport,
		url: row.url,
		authMode: row.authMode,
		command: row.command,
		args: row.args,
		headers: secretNames(row.headers),
		env: secretNames(row.env),
		tools: row.tools,
		toolCount: row.tools.length,
		isWorking: row.tools.length > 0 && (row.transport !== "stdio" || env.TALQO_MCP_ALLOW_STDIO),
		isDisabled: row.isDisabled,
		hasOAuthClientSecret: row.oauthClientSecret !== null,
		oauthClientId: row.oauthClientId,
		oauthIssuer: row.oauthIssuer,
		oauthStatus: oauthStatusOf(row),
		revision: row.revision,
	}
}

function assertValidHttpConnection(input: McpHttpInput): void {
	let url: URL
	try {
		url = new URL(input.url)
	} catch {
		throw new InvalidMcpServerError("Address must be a valid http or https URL")
	}
	if (!URL_SCHEMES.has(url.protocol)) throw new InvalidMcpServerError("Address must use http or https")
	if (input.authMode === "oauth" && input.oauthIssuer?.trim()) {
		let issuer: URL
		try {
			issuer = new URL(input.oauthIssuer.trim())
		} catch {
			throw new InvalidMcpServerError("Authorization service address must be a valid http or https URL")
		}
		if (!URL_SCHEMES.has(issuer.protocol) || issuer.username || issuer.password)
			throw new InvalidMcpServerError("Authorization service address must use http or https")
	}
	for (const name of Object.keys(input.headers ?? {})) {
		const lower = name.toLowerCase()
		if (lower.startsWith(RESERVED_HEADER_PREFIX)) throw new InvalidMcpServerError(`${name} is reserved by MCP`)
	}
}

function assertValid(input: McpCreateInput): void {
	if (!input.name.trim() || input.name.length > MCP_SERVER_NAME_MAX_LENGTH)
		throw new InvalidMcpServerNameError(`Name must be 1-${MCP_SERVER_NAME_MAX_LENGTH} characters`)
	// The name becomes part of provider tool names, whose grammars accept printable ASCII only.
	if (!/^[\u0020-\u007E]+$/.test(input.name))
		throw new InvalidMcpServerNameError("Name must contain ASCII characters only")
	if (input.transport === "stdio" && !env.TALQO_MCP_ALLOW_STDIO)
		throw new McpStdioDisabledError("Stdio MCP servers are disabled on this deployment (TALQO_MCP_ALLOW_STDIO=false)")
	if (input.transport === "http") assertValidHttpConnection(input)
}

/**
 * Secrets come back masked, so an update carries only entered values plus the names to forget.
 * Whatever the operator leaves out keeps its stored envelope instead of being erased.
 */
function mergeSecrets(
	existing: CredentialSecretMap | null | undefined,
	serverId: string,
	input: Record<string, string> | undefined,
	remove: Array<string> | undefined,
	purpose: "env" | "header",
): CredentialSecretMap {
	const merged: CredentialSecretMap = { ...existing }
	for (const name of remove ?? []) delete merged[name]
	for (const [name, value] of Object.entries(input ?? {})) merged[name] = vault.encrypt(value, { serverId, purpose })
	return merged
}

type TransportColumns = McpServerPatch & Pick<NewMcpServer, "transport">

type OAuthConfigColumns = Pick<NewMcpServer, "oauthClientId" | "oauthClientSecret" | "oauthIssuer">

function effectiveOAuthClientId(input: McpHttpInput, existing?: McpServerRow): string | null {
	if (input.oauthClientId !== undefined) return input.oauthClientId.trim() || null
	return existing?.oauthClientId ?? null
}

function effectiveOAuthIssuer(input: McpHttpInput, existing?: McpServerRow, clientId?: string | null): string | null {
	const id = clientId ?? effectiveOAuthClientId(input, existing)
	if (id === null) return null
	if (input.oauthIssuer !== undefined) return input.oauthIssuer.trim() || null
	return existing?.oauthClientId === id ? (existing.oauthIssuer ?? null) : null
}

function oauthApplicationChanged(existing: McpServerRow, input: McpHttpInput): boolean {
	if (input.authMode !== "oauth") return existing.authMode === "oauth"
	const clientId = effectiveOAuthClientId(input, existing)
	const issuer = effectiveOAuthIssuer(input, existing, clientId)
	const secretProvided = Boolean(input.oauthClientSecret)
	return clientId !== existing.oauthClientId || issuer !== existing.oauthIssuer || secretProvided
}

function oauthConfigColumns(serverId: string, input: McpHttpInput, existing?: McpServerRow): OAuthConfigColumns {
	if (input.authMode !== "oauth") return { oauthClientId: null, oauthClientSecret: null, oauthIssuer: null }
	const clientId = effectiveOAuthClientId(input, existing)
	const issuer = effectiveOAuthIssuer(input, existing, clientId)
	const providedSecret = input.oauthClientSecret
	if (providedSecret && clientId === null)
		throw new InvalidMcpServerError("Application client ID is required with a client secret")
	let clientSecret: OAuthConfigColumns["oauthClientSecret"] = null
	if (clientId !== null && providedSecret) {
		clientSecret = vault.encrypt(providedSecret, { serverId, purpose: "oauth-client-secret" })
	} else if (clientId !== null && existing?.oauthClientId === clientId) {
		clientSecret = existing.oauthClientSecret ?? null
	}
	if (clientSecret && !issuer)
		throw new InvalidMcpServerError("Authorization service address is required with a client secret")
	return { oauthClientId: clientId, oauthClientSecret: clientSecret, oauthIssuer: issuer }
}

function httpColumns(serverId: string, input: McpHttpInput, existing?: McpServerRow): TransportColumns {
	return {
		transport: input.transport,
		url: input.url,
		authMode: input.authMode,
		headers:
			input.authMode === "headers"
				? mergeSecrets(existing?.headers, serverId, input.headers, input.deleteHeaders, "header")
				: null,
		command: null,
		args: [],
		env: {},
		...oauthConfigColumns(serverId, input, existing),
	}
}

function stdioColumns(serverId: string, input: McpStdioInput, existing?: CredentialSecretMap | null): TransportColumns {
	return {
		transport: input.transport,
		url: null,
		authMode: null,
		headers: null,
		command: input.command,
		args: input.args ?? [],
		env: mergeSecrets(existing, serverId, input.env, input.deleteEnv, "env"),
	}
}

/** Existing tools keep their enabled flag. New tools start enabled. */
function mergeTools(previous: Array<McpToolSnapshot>, discovered: Array<McpToolSnapshot>): Array<McpToolSnapshot> {
	const previousByName = new Map(previous.map((tool) => [tool.name, tool.enabled]))
	return discovered.map((tool) => ({ ...tool, enabled: previousByName.get(tool.name) ?? true }))
}

/** The toggle path always sends the complete list, so an explicit empty list disables everything. */
function applySelection(
	previous: Array<McpToolSnapshot>,
	updates: Array<{ enabled: boolean; name: string }>,
): Array<McpToolSnapshot> {
	const enabled = new Set(updates.filter((entry) => entry.enabled).map((entry) => entry.name))
	return previous.map((tool) => ({ ...tool, enabled: enabled.has(tool.name) }))
}

function endpointChanged(existing: McpServerRow, input: McpCreateInput): boolean {
	if (existing.transport !== input.transport) return true
	if (input.transport === "http") return existing.url !== input.url || existing.authMode !== input.authMode
	return existing.command !== input.command || JSON.stringify(existing.args) !== JSON.stringify(input.args ?? [])
}

function backgroundAuthProviderFor(row: McpServerRow) {
	if (row.authMode !== "oauth") return undefined
	// Chat and discovery never register a client or start interactive authorization.
	if (!hasStoredClientInformation(row) || row.oauthTokens === null) return undefined
	return createBackgroundProvider(row, vault)
}

/** A connection works when it offered tools. A failure leaves the configuration and any snapshot alone. */
async function withDiscoveredTools(row: McpServerRow, annotate: Annotate): Promise<McpServerRow> {
	const discovered = await discoverTools(row, { vault, authProviderFor: backgroundAuthProviderFor })
	annotate({ "mcp.tools_discovered": discovered.length })
	if (discovered.length === 0) return row
	return (await repo.update(row.id, { tools: mergeTools(row.tools, discovered) })) ?? row
}

export async function listServers(agentId: string): Promise<Array<McpServerView>> {
	return (await repo.listForAgent(agentId)).map(toView)
}

export async function getServer(agentId: string, serverId: string): Promise<McpServerView> {
	return toView(await ownedRow(agentId, serverId))
}

export async function createServer(
	agentId: string,
	input: McpCreateInput,
	annotate: Annotate = () => {},
): Promise<McpServerView> {
	assertValid(input)
	const id = crypto.randomUUID()
	try {
		const row = await repo.insert({
			id,
			agentId,
			name: input.name.trim(),
			...(input.transport === "http" ? httpColumns(id, input) : stdioColumns(id, input)),
		})
		return toView(await withDiscoveredTools(row, annotate))
	} catch (error) {
		if (isUniqueViolation(error)) throw new DuplicateMcpServerNameError(`Already named ${input.name}`)
		if (isForeignKeyViolation(error)) throw new UnknownAgentError(`Agent ${agentId} not found`)
		throw error
	}
}

export async function updateServer(
	agentId: string,
	serverId: string,
	input: McpUpdateInput,
	annotate: Annotate = () => {},
): Promise<McpServerView> {
	const existing = await ownedRow(agentId, serverId)
	assertValid(input)
	const base =
		input.transport === "http" ? httpColumns(serverId, input, existing) : stdioColumns(serverId, input, existing.env)
	// A changed endpoint invalidates the snapshot; otherwise the operator's toggles are applied to it.
	const changed =
		endpointChanged(existing, input) || (input.transport === "http" && oauthApplicationChanged(existing, input))
	annotate({ "mcp.endpoint_changed": changed })
	let tools = existing.tools
	if (changed) {
		tools = []
	} else if (input.tools !== undefined) {
		tools = applySelection(existing.tools, input.tools)
	}
	const oauthInvalidation: Partial<McpServerRow> = {}
	if (changed) {
		oauthInvalidation.oauthClientInfo = null
		oauthInvalidation.oauthConfigGeneration = existing.oauthConfigGeneration + 1
		oauthInvalidation.oauthPending = null
		oauthInvalidation.oauthServerInfo = null
		oauthInvalidation.oauthTokens = null
		// A connection leaving OAuth mode must not keep application credentials.
		if (!(input.transport === "http" && input.authMode === "oauth")) {
			oauthInvalidation.oauthClientId = null
			oauthInvalidation.oauthClientSecret = null
			oauthInvalidation.oauthIssuer = null
		}
	}
	const saved = await repo.updateAtRevision(
		serverId,
		{ ...base, ...oauthInvalidation, name: input.name.trim(), tools },
		input.expectedRevision,
	)
	if (!saved) throw new RevisionConflictError("Connection changed; reload and retry")
	return toView(await withDiscoveredTools(saved, annotate))
}

export async function deleteServer(agentId: string, serverId: string): Promise<void> {
	await ownedRow(agentId, serverId)
	await repo.remove(serverId)
}

/** Toggling disabled leaves configuration and secrets unchanged. */
export async function setServerDisabled(
	agentId: string,
	serverId: string,
	isDisabled: boolean,
): Promise<McpServerView> {
	const row = await ownedRow(agentId, serverId)
	if (!isDisabled && row.transport === "stdio" && !env.TALQO_MCP_ALLOW_STDIO) throw new McpStdioDisabledError()
	return toView((await repo.update(serverId, { isDisabled })) ?? row)
}

function validatedOrigin(originHeader: string | undefined, fallbackOrigin: string): string {
	let origin = fallbackOrigin
	if (originHeader) {
		try {
			const url = new URL(originHeader)
			if (
				(url.protocol === "http:" || url.protocol === "https:") &&
				!url.username &&
				!url.password &&
				url.origin === originHeader
			)
				origin = url.origin
		} catch {
			// Fall back to the request origin.
		}
	}
	const url = new URL(origin)
	if (env.NODE_ENV === "production" && url.protocol !== "https:")
		throw new McpOAuthError("Account connection requires HTTPS")
	return url.origin
}

export async function startOAuthAuthorization(
	agentId: string,
	serverId: string,
	input: { fallbackOrigin: string; origin?: string; sessionTokenHash: string; userId: string },
): Promise<{ authorizationServerHost: string; authorizationUrl: string }> {
	const origin = validatedOrigin(input.origin, input.fallbackOrigin)
	const existing = await ownedRow(agentId, serverId)
	if (existing.authMode !== "oauth" || !existing.url)
		throw new McpOAuthError("This connection does not use account authorization")
	const state = generateOpaqueToken()
	const redirectUri = `${origin}/api/agents/${agentId}/mcp-servers/${serverId}/oauth/callback`
	const pending: McpOAuthPending = {
		expiresAt: new Date(Date.now() + OAUTH_ATTEMPT_TTL_MS).toISOString(),
		origin,
		redirectUri,
		sessionTokenHash: input.sessionTokenHash,
		state,
		userId: input.userId,
	}
	await repo.updateOAuth(serverId, existing.oauthConfigGeneration, {
		oauthPending: vault.encrypt(pending, { purpose: "oauth-pending", serverId }),
	})
	const captured: { authorizationUrl?: URL } = {}
	const provider = createOAuthProvider({
		captured,
		mode: "interactive",
		pending,
		redirectUri,
		row: existing,
		state,
		vault,
	})
	await discoverTools(existing, { authProviderFor: () => provider, vault })
	if (!captured.authorizationUrl) {
		await repo.updateOAuth(serverId, existing.oauthConfigGeneration, { oauthPending: null })
		throw new McpOAuthError("Account connection could not be started. Check the connection and try again")
	}
	return { authorizationServerHost: captured.authorizationUrl.host, authorizationUrl: captured.authorizationUrl.href }
}

export async function handleOAuthCallback(
	agentId: string,
	serverId: string,
	input: {
		code?: string
		error?: string
		iss?: string
		sessionTokenHash: string
		state?: string
		userId: string
	},
): Promise<void> {
	const row = await repo.find(serverId)
	if (row?.agentId !== agentId) return
	const pending = oauthPendingOf(vault, row)
	if (!pending) return
	if (input.state !== pending.state) return
	if (pending.userId !== input.userId || pending.sessionTokenHash !== input.sessionTokenHash) return
	// Claim the attempt by bumping the generation: a concurrent callback then fails its own claim.
	const generation = row.oauthConfigGeneration
	const claimed = await repo.updateOAuth(serverId, generation, {
		oauthConfigGeneration: generation + 1,
		oauthPending: null,
	})
	if (!claimed) return
	// A consumed attempt that does not connect clears the registered client, so the
	// derived status returns to not_connected; the next attempt registers again.
	const forgetStoredClient = async () => {
		const fresh = await repo.find(serverId)
		if (fresh?.oauthConfigGeneration === generation + 1 && fresh.oauthTokens === null)
			await repo.updateOAuth(serverId, generation + 1, { oauthClientInfo: null, oauthServerInfo: null })
	}
	if (Date.parse(pending.expiresAt) <= Date.now()) {
		await forgetStoredClient()
		return
	}
	if (input.error !== undefined) {
		await forgetStoredClient()
		return
	}
	if (!input.code || row.authMode !== "oauth" || !row.url) {
		await forgetStoredClient()
		return
	}
	try {
		const provider = createOAuthProvider({
			mode: "callback",
			pending,
			redirectUri: pending.redirectUri,
			row: claimed,
			state: input.state,
			vault,
		})
		await auth(provider, {
			authorizationCode: input.code,
			callbackIssuer: input.iss,
			callbackState: input.state,
			fetchFn: oauthFetch,
			serverUrl: row.url,
		})
		const fresh = await repo.find(serverId)
		if (fresh?.oauthConfigGeneration !== generation + 1) return
		await withDiscoveredTools(fresh, () => {})
	} catch (error) {
		console.error("mcp.oauth.callback_failed", {
			category: error instanceof Error ? error.name : "unknown",
			operation: "callback",
			serverId,
		})
		await forgetStoredClient()
	}
}

export async function disconnectOAuth(agentId: string, serverId: string): Promise<McpServerView> {
	const existing = await ownedRow(agentId, serverId)
	if (existing.authMode !== "oauth") throw new McpOAuthError("This connection does not use account authorization")
	await repo.update(serverId, {
		oauthClientInfo: null,
		oauthConfigGeneration: existing.oauthConfigGeneration + 1,
		oauthPending: null,
		oauthServerInfo: null,
		oauthTokens: null,
	})
	return toView(await ownedRow(agentId, serverId))
}

/** Called from `conversation.run`, where an abort signal exists. Chat never fails because of MCP. */
export async function openTools(agentId: string, signal: AbortSignal): Promise<OpenTools> {
	const enabled = (await repo.listForAgent(agentId)).filter((row) => !row.isDisabled)
	// A server can degrade once per colliding tool name, so count servers, not callbacks.
	const degraded = new Set<string>()
	const opened = await openServerTools(enabled, {
		authProviderFor: backgroundAuthProviderFor,
		vault,
		signal,
		onDegraded(row, error) {
			degraded.add(row.id)
			console.error("mcp.server.degraded", { agentId, serverId: row.id, transport: row.transport, error })
		},
	})
	return { ...opened, degradedServers: degraded.size }
}
