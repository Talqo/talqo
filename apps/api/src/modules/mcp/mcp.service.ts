import type { Annotate } from "@/http/wide-event.ts"
import type { CredentialSecretMap } from "@/lib/credential-vault.ts"
import type { OAuthClientInformation } from "@ai-sdk/mcp"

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
	McpSecretName,
	McpServerView,
	McpStdioInput,
	McpToolSnapshot,
	McpUpdateInput,
} from "./mcp.types.ts"

import { discoverTools, oauthFetch, openTools as openServerTools } from "./mcp.client.ts"
import { createBackgroundProvider, createOAuthProvider, oauthPendingOf } from "./mcp.oauth-provider.ts"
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

function toView(row: McpServerRow): McpServerView {
	const needsAuthorization = row.authMode === "oauth" && row.oauthTokens === null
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
		isWorking: row.tools.length > 0 && (row.transport !== "stdio" || env.TALQO_MCP_ALLOW_STDIO) && !needsAuthorization,
		isDisabled: row.isDisabled,
		needsAuthorization,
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

function httpColumns(
	serverId: string,
	input: McpHttpInput,
	existingHeaders?: CredentialSecretMap | null,
): TransportColumns {
	return {
		transport: input.transport,
		url: input.url,
		authMode: input.authMode,
		headers:
			input.authMode === "headers"
				? mergeSecrets(existingHeaders, serverId, input.headers, input.deleteHeaders, "header")
				: null,
		command: null,
		args: [],
		env: {},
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
	if (row.oauthClientInfo === null || row.oauthTokens === null) return undefined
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
	const row = await ownedRow(agentId, serverId)
	if (row.revision === 0) throw new McpServerNotFoundError()
	return toView(row)
}

export async function createServer(
	agentId: string,
	input: McpCreateInput,
	annotate: Annotate = () => {},
): Promise<McpServerView> {
	assertValid(input)
	const id = crypto.randomUUID()
	const oauth = input.transport === "http" && input.authMode === "oauth"
	await repo.removeOAuthDrafts(agentId, input.name.trim(), new Date(Date.now() - OAUTH_ATTEMPT_TTL_MS))
	const row = await insertServer({
		id,
		agentId,
		name: input.name.trim(),
		revision: oauth ? 0 : 1,
		...(input.transport === "http" ? httpColumns(id, input) : stdioColumns(id, input)),
	})
	return toView(oauth ? row : await withDiscoveredTools(row, annotate))
}

async function insertServer(values: NewMcpServer): Promise<McpServerRow> {
	try {
		return await repo.insert(values)
	} catch (error) {
		if (isUniqueViolation(error)) throw new DuplicateMcpServerNameError(`Already named ${values.name}`)
		if (isForeignKeyViolation(error)) throw new UnknownAgentError(`Agent ${values.agentId} not found`)
		throw error
	}
}

type OAuthContext = { fallbackOrigin: string; origin?: string; sessionTokenHash: string; userId: string }
type ConnectionSave = { server: McpServerView } | { authorizationUrl: string }

export async function createConnection(
	agentId: string,
	input: McpCreateInput,
	context: OAuthContext,
	annotate: Annotate = () => {},
): Promise<ConnectionSave> {
	const server = await createServer(agentId, input, annotate)
	return server.needsAuthorization ? startMcpOAuth(agentId, server.id, context) : { server }
}

export async function updateConnection(
	agentId: string,
	serverId: string,
	input: McpUpdateInput,
	context: OAuthContext,
	annotate: Annotate = () => {},
): Promise<ConnectionSave> {
	const row = await ownedRow(agentId, serverId)
	if (row.revision === 0) throw new McpServerNotFoundError()
	assertValid(input)
	if (row.revision !== input.expectedRevision) throw new RevisionConflictError()
	if (input.transport === "http" && input.authMode === "oauth" && endpointChanged(row, input))
		return startMcpOAuth(agentId, serverId, context, input)
	return { server: await updateServer(agentId, serverId, input, annotate) }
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
		input.transport === "http"
			? httpColumns(serverId, input, existing.headers)
			: stdioColumns(serverId, input, existing.env)
	// A changed endpoint invalidates the snapshot; otherwise the operator's toggles are applied to it.
	const changed = endpointChanged(existing, input)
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
		oauthInvalidation.oauthTokens = null
	}
	// Guarding the invalidation on generation too keeps a concurrent OAuth start from landing on the same generation.
	const saved = await repo.updateAtRevision(
		serverId,
		{ ...base, ...oauthInvalidation, name: input.name.trim(), tools },
		input.expectedRevision,
		changed ? existing.oauthConfigGeneration : undefined,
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

/** A clean http(s) origin only: origin equality rules out credentials and paths. */
function cleanOrigin(originHeader: string | undefined): string | undefined {
	if (!originHeader) return undefined
	try {
		const url = new URL(originHeader)
		if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === originHeader) return url.origin
	} catch {
		// Fall back to the request origin.
	}
	return undefined
}

function validatedOrigin(originHeader: string | undefined, fallbackOrigin: string): string {
	const url = new URL(cleanOrigin(originHeader) ?? fallbackOrigin)
	if (env.NODE_ENV === "production" && url.protocol !== "https:")
		throw new McpOAuthError("Account connection requires HTTPS")
	return url.origin
}

function clientInformationForAttempt(
	row: McpServerRow,
	configuration?: McpUpdateInput,
): OAuthClientInformation | undefined {
	if (!row.oauthClientInfo || (configuration && endpointChanged(row, configuration))) return undefined
	return vault.decrypt<OAuthClientInformation>(row.oauthClientInfo, { purpose: "oauth-client-info", serverId: row.id })
}

export async function startMcpOAuth(
	agentId: string,
	serverId: string,
	input: OAuthContext,
	configuration?: McpUpdateInput & McpHttpInput,
): Promise<{ authorizationUrl: string }> {
	const existing = await ownedRow(agentId, serverId)
	const origin = validatedOrigin(input.origin, input.fallbackOrigin)
	const target = configuration ? { ...existing, ...httpColumns(serverId, configuration) } : existing
	if (target.authMode !== "oauth" || !target.url)
		throw new McpOAuthError("This connection does not use account authorization")
	const state = generateOpaqueToken()
	const redirectUri = `${origin}/api/agents/${agentId}/mcp-servers/${serverId}/oauth/callback`
	const pending: McpOAuthPending = {
		clientInformation: clientInformationForAttempt(existing, configuration),
		configuration,
		expiresAt: new Date(Date.now() + OAUTH_ATTEMPT_TTL_MS).toISOString(),
		redirectUri,
		sessionTokenHash: input.sessionTokenHash,
		state,
		userId: input.userId,
	}
	// Storing the attempt bumps the generation, so a concurrent start invalidates this
	// attempt's provider writes and failure cleanup instead of being overwritten by them.
	const stored = await repo.updateOAuth(
		serverId,
		{
			oauthConfigGeneration: existing.oauthConfigGeneration + 1,
			oauthPending: vault.encrypt(pending, { purpose: "oauth-pending", serverId }),
		},
		existing.oauthConfigGeneration,
	)
	if (!stored) throw new McpOAuthError("Connection changed; reload and retry")
	const captured: { authorizationUrl?: URL } = {}
	const provider = createOAuthProvider({ captured, pending, redirectUri, row: stored, vault })
	await discoverTools(target, { authProviderFor: () => provider, vault })
	if (!captured.authorizationUrl) {
		console.error("mcp.oauth.start_failed", {
			agentId,
			operation: "start",
			serverId,
			transport: existing.transport,
		})
		await repo.updateOAuth(serverId, { oauthPending: null }, stored.oauthConfigGeneration)
		await repo.removeOAuthDraft(serverId, stored.oauthConfigGeneration)
		throw new McpOAuthError("Account connection could not be started. Check the connection and try again")
	}
	return { authorizationUrl: captured.authorizationUrl.href }
}

type OAuthCallbackInput = {
	code?: string
	error?: string
	iss?: string
	sessionTokenHash: string
	state?: string
	userId: string
}

function connectableAttempt(
	row: McpServerRow,
	pending: McpOAuthPending,
	input: OAuthCallbackInput,
): { code: string; serverUrl: string } | undefined {
	const serverUrl = pending.configuration?.url ?? row.url
	if (Date.parse(pending.expiresAt) <= Date.now() || input.error !== undefined || !input.code || !serverUrl)
		return undefined
	return { code: input.code, serverUrl }
}

function authorizedPatch(row: McpServerRow, pending: McpOAuthPending): Partial<McpServerRow> {
	if (!pending.tokens || !pending.clientInformation) throw new McpOAuthError("Authorization did not finish")
	const configuration = pending.configuration
	const patch: Partial<McpServerRow> = {
		oauthClientInfo: vault.encrypt(pending.clientInformation, { purpose: "oauth-client-info", serverId: row.id }),
		oauthTokens: vault.encrypt(pending.tokens, { purpose: "oauth-tokens", serverId: row.id }),
	}
	if (configuration) {
		Object.assign(patch, httpColumns(row.id, configuration), {
			name: configuration.name.trim(),
			revision: configuration.expectedRevision + 1,
			tools: endpointChanged(row, configuration) ? [] : applySelection(row.tools, configuration.tools ?? row.tools),
		})
	} else if (row.revision === 0) {
		patch.revision = 1
	}
	return patch
}

async function exchangeOAuthCode(
	agentId: string,
	claimed: McpServerRow,
	pending: McpOAuthPending,
	attempt: { code: string; serverUrl: string },
	input: OAuthCallbackInput,
): Promise<boolean> {
	try {
		const provider = createOAuthProvider({
			pending,
			redirectUri: pending.redirectUri,
			row: claimed,
			vault,
		})
		await auth(provider, {
			authorizationCode: attempt.code,
			callbackIssuer: input.iss,
			callbackState: input.state,
			fetchFn: oauthFetch,
			serverUrl: attempt.serverUrl,
		})
		const saved = await repo.updateOAuth(
			claimed.id,
			authorizedPatch(claimed, pending),
			claimed.oauthConfigGeneration,
			pending.configuration?.expectedRevision,
		)
		if (!saved) return false
		await withDiscoveredTools(saved, () => {})
		return true
	} catch (error) {
		console.error("mcp.oauth.callback_failed", {
			agentId,
			category: error instanceof Error ? error.name : "unknown",
			operation: "callback",
			serverId: claimed.id,
			transport: claimed.transport,
		})
		await repo.removeOAuthDraft(claimed.id, claimed.oauthConfigGeneration)
		return false
	}
}

function attemptMatches(pending: McpOAuthPending | undefined, input: OAuthCallbackInput): pending is McpOAuthPending {
	return (
		pending !== undefined &&
		input.state === pending.state &&
		pending.userId === input.userId &&
		pending.sessionTokenHash === input.sessionTokenHash
	)
}

export async function handleMcpOAuthCallback(
	agentId: string,
	serverId: string,
	input: OAuthCallbackInput,
): Promise<boolean> {
	// The provider redirects here after consent; a deleted or stale connection must still land back on the dashboard.
	const row = await repo.find(serverId)
	if (row?.agentId !== agentId) return false
	const pending = oauthPendingOf(vault, row)
	if (!attemptMatches(pending, input)) return false
	// Claim the attempt by bumping the generation: a concurrent callback then fails its own claim.
	const claimed = await repo.updateOAuth(
		serverId,
		{ oauthConfigGeneration: row.oauthConfigGeneration + 1, oauthPending: null },
		row.oauthConfigGeneration,
	)
	if (!claimed) return false
	const attempt = connectableAttempt(claimed, pending, input)
	if (!attempt) {
		await repo.removeOAuthDraft(serverId, claimed.oauthConfigGeneration)
		return false
	}
	return exchangeOAuthCode(agentId, claimed, pending, attempt, input)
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
