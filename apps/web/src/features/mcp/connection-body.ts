import type { CreateMcpServerBody } from "@/api/generated/models/mcp/createMcpServerBody.zod"
import type { UpdateMcpServerBody } from "@/api/generated/models/mcp/updateMcpServerBody.zod"
import type { McpServer } from "@/api/generated/models/mcpServer.zod"
import type { ArgumentRow } from "@/features/mcp/mcp-arguments"

import { type EnvVariable, toEnvRecord } from "@/features/mcp/mcp-env-variables"

/** Mirrors the API's MCP_SERVER_NAME_MAX_LENGTH; the server rejects anything beyond it. */
export const MCP_SERVER_NAME_LIMIT = 80

/**
 * Rebuilds an update body from pieces the dialog or the card assembled. Secrets travel as entered
 * values plus the names to forget; whatever is mentioned in neither keeps its stored envelope.
 */
type UpdateAssembly = Pick<McpServer, "name" | "revision"> & {
	server: UpdateMcpServerBody["server"]
}

function toUpdateBody(base: UpdateAssembly, tools?: Array<{ enabled: boolean; name: string }>): UpdateMcpServerBody {
	return {
		name: base.name,
		expectedRevision: base.revision,
		...(tools && { tools }),
		server: base.server,
	}
}

/** The endpoint and secrets as the operator left them; the stored tool selection is untouched. */
function storedServer(server: McpServer): UpdateMcpServerBody["server"] {
	return server.transport === "http"
		? { transport: "http", url: server.url ?? "", authMode: server.authMode ?? "none" }
		: { transport: "stdio", command: server.command ?? "", args: server.args }
}

/** The toggle path always sends the complete list, so an explicit empty list deselects everything. */
export function toggledBody(server: McpServer, name: string, enabled: boolean): UpdateMcpServerBody {
	return toUpdateBody(
		{ name: server.name, revision: server.revision, server: storedServer(server) },
		toggleTool(server.tools, name, enabled).map((tool) => ({ enabled: tool.enabled, name: tool.name })),
	)
}

function toggleTool(tools: McpServer["tools"], name: string, enabled: boolean): McpServer["tools"] {
	return tools.map((tool) => (tool.name === name ? { ...tool, enabled } : tool))
}

export function connectionSummary(server: McpServer): string {
	return server.transport === "http" ? (server.url ?? "") : [server.command, ...server.args].join(" ")
}

export type ConnectionDraft = {
	name: string
	transport: "http" | "stdio"
	url: string
	authMode: "none" | "headers" | "oauth"
	command: string
	args: Array<ArgumentRow>
	headers: Array<EnvVariable>
	env: Array<EnvVariable>
	oauthClientId: string
	oauthClientSecret: string
	oauthIssuer: string
}

export const EMPTY_DRAFT: ConnectionDraft = {
	name: "",
	transport: "http",
	url: "",
	authMode: "none",
	command: "",
	args: [],
	headers: [],
	env: [],
	oauthClientId: "",
	oauthClientSecret: "",
	oauthIssuer: "",
}

export type DraftReason =
	| "nameRequired"
	| "nameAscii"
	| "nameTooLong"
	| "addressRequired"
	| "commandRequired"
	| "secretRequired"
	| "oauthSecretNeedsClient"
	| "oauthSecretNeedsIssuer"

type StoredSecrets = { env: Array<{ name: string }>; headers: Array<{ name: string }> }

/**
 * Rows are typed in place, so only entered values are sent and a stored name missing from the
 * rows is forgotten. Blanks are filtered and repeats collapse here rather than at save time.
 */
function secretsDiff(rows: Array<EnvVariable>, stored: Array<{ name: string }>) {
	const record = toEnvRecord(rows)
	const present = new Set(rows.map(({ name }) => name.trim()).filter(Boolean))
	const removed = stored.map(({ name }) => name).filter((name) => !present.has(name))
	return { record, removed }
}

function secretFields(
	rows: Array<EnvVariable>,
	stored: Array<{ name: string }>,
	recordKey: "env" | "headers",
	deleteKey: "deleteEnv" | "deleteHeaders",
) {
	const { record, removed } = secretsDiff(rows, stored)
	return {
		...(Object.keys(record).length > 0 && { [recordKey]: record }),
		...(removed.length > 0 && { [deleteKey]: removed }),
	}
}

function oauthFields(draft: ConnectionDraft, editing: boolean) {
	const clientId = draft.oauthClientId.trim()
	const issuer = draft.oauthIssuer.trim()
	const fields: { oauthClientId?: string; oauthClientSecret?: string; oauthIssuer?: string } = {}
	// An explicit empty value on edit clears the stored application credential.
	if (editing) {
		fields.oauthClientId = clientId
		fields.oauthIssuer = issuer
	} else {
		if (clientId) fields.oauthClientId = clientId
		if (issuer) fields.oauthIssuer = issuer
	}
	if (draft.oauthClientSecret) fields.oauthClientSecret = draft.oauthClientSecret
	return fields
}

function serverOf(draft: ConnectionDraft, stored?: StoredSecrets) {
	if (draft.transport === "http") {
		const base = { transport: "http" as const, url: draft.url.trim(), authMode: draft.authMode }
		if (draft.authMode === "oauth") return { ...base, ...oauthFields(draft, stored !== undefined) }
		if (draft.authMode !== "headers") return base
		return { ...base, ...secretFields(draft.headers, stored?.headers ?? [], "headers", "deleteHeaders") }
	}
	const args = [...new Set(draft.args.map(({ value }) => value.trim()).filter((argument) => argument.length > 0))]
	return {
		transport: "stdio" as const,
		command: draft.command.trim(),
		args,
		...secretFields(draft.env, stored?.env ?? [], "env", "deleteEnv"),
	}
}

type CreateResult = { ok: true; body: CreateMcpServerBody } | { ok: false; reason: DraftReason }
type UpdateResult = { ok: true; body: UpdateMcpServerBody } | { ok: false; reason: DraftReason }

/**
 * Rows are added empty, so untouched rows never block saving. A value without a name goes nowhere
 * on either path; a name without a value only blocks creating, where there is nothing stored to keep.
 */
export function invalidSecretRow(rows: Array<EnvVariable>, requireSecretValue: boolean): EnvVariable | undefined {
	return rows.find(({ name, value }) => (name.trim() ? requireSecretValue && !value : Boolean(value)))
}

function secretRefused(rows: Array<EnvVariable>, requireSecretValue: boolean): boolean {
	return invalidSecretRow(rows, requireSecretValue) !== undefined
}

function nameReason(draft: ConnectionDraft): DraftReason | undefined {
	if (!draft.name.trim()) return "nameRequired"
	// The name becomes part of provider tool names, whose grammars accept printable ASCII only.
	if (!/^[\u0020-\u007E]+$/.test(draft.name)) return "nameAscii"
	// Mirrors the API limit; the server re-checks and answers invalid-mcp-server-name.
	if (draft.name.trim().length > MCP_SERVER_NAME_LIMIT) return "nameTooLong"
	return undefined
}

function connectionReason(draft: ConnectionDraft, requireSecretValue: boolean): DraftReason | undefined {
	if (draft.transport === "http") {
		if (!draft.url.trim()) return "addressRequired"
		if (draft.authMode === "headers" && secretRefused(draft.headers, requireSecretValue)) return "secretRequired"
		if (draft.authMode === "oauth" && draft.oauthClientSecret) {
			if (!draft.oauthClientId.trim()) return "oauthSecretNeedsClient"
			if (!draft.oauthIssuer.trim()) return "oauthSecretNeedsIssuer"
		}
		return undefined
	}
	if (!draft.command.trim()) return "commandRequired"
	if (secretRefused(draft.env, requireSecretValue)) return "secretRequired"
	return undefined
}

function validate(draft: ConnectionDraft, requireSecretValue: boolean): DraftReason | undefined {
	return nameReason(draft) ?? connectionReason(draft, requireSecretValue)
}

export function toCreateBody(draft: ConnectionDraft): CreateResult {
	const reason = validate(draft, true)
	return reason ? { ok: false, reason } : { ok: true, body: { name: draft.name.trim(), server: serverOf(draft) } }
}

/** Editing keeps every stored tool selection; only the endpoint and secrets on the form can change. */
export function toEditBody(draft: ConnectionDraft, server: Pick<McpServer, "revision"> & StoredSecrets): UpdateResult {
	const reason = validate(draft, false)
	if (reason) return { ok: false, reason }
	return {
		ok: true,
		body: toUpdateBody({
			name: draft.name.trim(),
			revision: server.revision,
			server: serverOf(draft, server),
		}),
	}
}
