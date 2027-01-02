import type { Annotation } from "@/http/wide-event.ts"

import { app } from "@/app.ts"
import { env } from "@/config/env.ts"
import { db, sql } from "@/db/client.ts"
import { createCredentialVault } from "@/lib/credential-vault.ts"
import { hashOpaqueToken } from "@/lib/opaque-token.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import { DEFAULT_PASSWORD, giveRole, login, testAdminId, uniqueUsername } from "@/test-helpers.ts"
import { beforeEach, describe, expect, it, spyOn } from "bun:test"
import { eq } from "drizzle-orm"
import { createHash } from "node:crypto"

import * as repository from "./mcp.repository.ts"
import { mcpServer } from "./mcp.schema.ts"
import * as service from "./mcp.service.ts"

const UNREACHABLE_URL = "http://127.0.0.1:1/mcp"

/** Access is declared per route, so a read-only member gets a role with exactly one permission. */
async function memberSession(permissions: Array<"agents:read" | "agents:manage">): Promise<string> {
	const username = uniqueUsername()
	const member = await identity.createUser({ username, password: DEFAULT_PASSWORD })
	await giveRole(member.id, permissions)
	return login(username)
}

/** Asserts the row was refused by a named check constraint, so a foreign key cannot pass for one. */
async function expectCheckViolation(insert: Promise<unknown>): Promise<void> {
	const error = await insert.then(
		() => null,
		(caught: unknown) => caught,
	)
	if (error == null) throw new Error("expected the insert to be refused")
	const text = [error, error instanceof Error ? error.cause : undefined]
		.map((part) => (part instanceof Error ? part.message : (JSON.stringify(part) ?? "")))
		.join(" ")
	expect(text).toMatch(/mcp_server_\w+_check/)
}

async function createAgent(name = `Shop assistant ${crypto.randomUUID().slice(0, 8)}`): Promise<string> {
	return (await agent.createAgent({ name, systemPrompt: "You help shoppers.", wordBlacklist: [] })).id
}

async function createStockServer() {
	const agentId = await createAgent()
	const created = await service.createServer(agentId, {
		name: "Stock",
		transport: "http",
		url: UNREACHABLE_URL,
		authMode: "none",
	})
	await db
		.update(mcpServer)
		.set({ tools: [{ name: "get_stock", description: "", enabled: true }] })
		.where(eq(mcpServer.id, created.id))
	return { agentId, created }
}

/** Flips the deployment gate off for one test; the returned function restores the cached env getter. */
function disableStdio(): () => void {
	const descriptor = Object.getOwnPropertyDescriptor(env, "TALQO_MCP_ALLOW_STDIO")
	if (!descriptor) throw new Error("env.TALQO_MCP_ALLOW_STDIO is not an own property")
	Object.defineProperty(env, "TALQO_MCP_ALLOW_STDIO", { ...descriptor, get: () => false })
	return () => Object.defineProperty(env, "TALQO_MCP_ALLOW_STDIO", descriptor)
}

const oauthError = (error: string, status = 400) => Response.json({ error, error_description: error }, { status })

/** A real OAuth authorization server plus MCP server on separate loopback origins. */
function createOAuthFixture() {
	const state = {
		accessToken: "access-1",
		counter: 1,
		deny: false,
		expectedClientId: "dynamic-client",
		expectedSecret: "dynamic-secret",
		lastClientAuth: "",
		lastResource: "",
		requireBasicAuth: false,
		omitChallengeSupport: false,
		firstRegistrationDelayMs: 0,
		pending: undefined as { challenge: string; clientId: string; redirectUri: string; resource: string } | undefined,
		refreshCalls: 0,
		refreshToken: "refresh-1",
		registerCalls: 0,
		rejectRefresh: false,
		validAccessToken: "access-1",
	}
	const servers: { as?: ReturnType<typeof Bun.serve>; mcp?: ReturnType<typeof Bun.serve> } = {}
	const asOrigin = () => `http://127.0.0.1:${servers.as?.port}`
	const mcpOrigin = () => `http://127.0.0.1:${servers.mcp?.port}`

	servers.as = Bun.serve({
		port: 0,
		fetch: async (request) => {
			const url = new URL(request.url)
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				return Response.json({
					authorization_endpoint: `${asOrigin()}/authorize`,
					authorization_response_iss_parameter_supported: true,
					code_challenge_methods_supported: state.omitChallengeSupport ? [] : ["S256"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					issuer: asOrigin(),
					registration_endpoint: `${asOrigin()}/register`,
					response_types_supported: ["code"],
					token_endpoint: `${asOrigin()}/token`,
					token_endpoint_auth_methods_supported: state.requireBasicAuth ? ["client_secret_basic"] : ["none"],
				})
			}
			if (url.pathname === "/register" && request.method === "POST") {
				state.registerCalls += 1
				const body = (await request.json()) as { redirect_uris?: Array<string> }
				if (state.registerCalls === 1 && state.firstRegistrationDelayMs > 0)
					await Bun.sleep(state.firstRegistrationDelayMs)
				return Response.json(
					{
						application_type: "web",
						client_id: state.expectedClientId,
						client_secret: state.expectedSecret,
						redirect_uris: body.redirect_uris ?? [],
						token_endpoint_auth_method: state.requireBasicAuth ? "client_secret_basic" : "client_secret_post",
					},
					{ status: 201 },
				)
			}
			if (url.pathname === "/authorize") {
				const redirectUri = url.searchParams.get("redirect_uri") ?? ""
				const stateParam = url.searchParams.get("state") ?? ""
				if (state.deny) {
					return Response.redirect(`${redirectUri}?error=access_denied&state=${stateParam}`, 302)
				}
				state.pending = {
					challenge: url.searchParams.get("code_challenge") ?? "",
					clientId: url.searchParams.get("client_id") ?? "",
					redirectUri,
					resource: url.searchParams.get("resource") ?? "",
				}
				state.lastResource = state.pending.resource
				const iss = `&iss=${encodeURIComponent(asOrigin())}`
				return Response.redirect(`${redirectUri}?code=code-1&state=${stateParam}${iss}`, 302)
			}
			if (url.pathname === "/token" && request.method === "POST") {
				const form = await request.formData()
				const field = (name: string) => {
					const value = form.get(name)
					return typeof value === "string" ? value : ""
				}
				const basic = request.headers.get("authorization")
				let clientId = field("client_id")
				let clientSecret = field("client_secret")
				const viaBasic = basic?.startsWith("Basic ") ?? false
				if (viaBasic) state.lastClientAuth = "basic"
				else state.lastClientAuth = clientSecret ? "post" : "none"
				if (viaBasic && basic) {
					const [id, secret] = atob(basic.slice(6)).split(":")
					clientId = decodeURIComponent((id ?? "").replaceAll("+", " "))
					clientSecret = decodeURIComponent((secret ?? "").replaceAll("+", " "))
				}
				if (state.requireBasicAuth && !viaBasic) return oauthError("invalid_client", 401)
				if (clientId !== state.expectedClientId) return oauthError("invalid_client", 401)
				if (state.expectedSecret && clientSecret !== state.expectedSecret) return oauthError("invalid_client", 401)
				const grant = field("grant_type")
				if (grant === "refresh_token") {
					if (field("refresh_token") !== state.refreshToken) return oauthError("invalid_grant")
					state.refreshCalls += 1
					if (state.rejectRefresh) return oauthError("invalid_grant")
					state.counter += 1
					state.accessToken = `access-${state.counter}`
					state.refreshToken = `refresh-${state.counter}`
					state.validAccessToken = state.accessToken
					if (field("resource") !== `${mcpOrigin()}/mcp`) return oauthError("invalid_target")
					return Response.json({
						access_token: state.accessToken,
						expires_in: 3600,
						refresh_token: state.refreshToken,
						token_type: "Bearer",
					})
				}
				if (grant !== "authorization_code") return oauthError("unsupported_grant_type")
				const pending = state.pending
				if (!pending || field("code") !== "code-1") return oauthError("invalid_grant")
				if (field("redirect_uri") !== pending.redirectUri) return oauthError("invalid_grant")
				if (field("resource") !== `${mcpOrigin()}/mcp`) return oauthError("invalid_target")
				const verifier = field("code_verifier")
				const challenge = createHash("sha256").update(verifier).digest("base64url")
				if (challenge !== pending.challenge) return oauthError("invalid_grant")
				state.validAccessToken = state.accessToken
				return Response.json({
					access_token: state.accessToken,
					expires_in: 3600,
					refresh_token: state.refreshToken,
					token_type: "Bearer",
				})
			}
			return new Response(null, { status: 404 })
		},
	})
	servers.mcp = Bun.serve({
		port: 0,
		fetch: async (request) => {
			const url = new URL(request.url)
			if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
				return Response.json({
					authorization_servers: [asOrigin()],
					resource: `${mcpOrigin()}/mcp`,
					scopes_supported: ["tools:read"],
				})
			}
			if (request.method !== "POST") return new Response(null, { status: 405 })
			if (request.headers.get("authorization") !== `Bearer ${state.validAccessToken}`) {
				return new Response(null, {
					headers: {
						"WWW-Authenticate": `Bearer resource_metadata="${mcpOrigin()}/.well-known/oauth-protected-resource",scope="tools:read"`,
					},
					status: 401,
				})
			}
			const body = (await request.json()) as {
				id?: unknown
				method?: string
				params?: { protocolVersion?: string }
			}
			const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result })
			if (body.method === "initialize")
				return reply({
					capabilities: { tools: {} },
					protocolVersion: body.params?.protocolVersion ?? "2025-06-18",
					serverInfo: { name: "stub", version: "0" },
				})
			if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
			if (body.method === "tools/list")
				return reply({
					tools: [
						{
							description: "Looks things up",
							inputSchema: { additionalProperties: false, properties: {}, type: "object" },
							name: "stub_lookup",
						},
					],
				})
			if (body.method === "tools/call")
				return reply({
					content: [
						{
							text: JSON.stringify({ authorization: request.headers.get("authorization") }),
							type: "text",
						},
					],
				})
			return Response.json(
				{ error: { code: -32_601, message: "unknown method" }, id: body.id, jsonrpc: "2.0" },
				{ status: 404 },
			)
		},
	})
	return {
		asOrigin,
		mcpUrl: () => `${mcpOrigin()}/mcp`,
		state,
		stop: async () => {
			await servers.mcp?.stop()
			await servers.as?.stop()
		},
	}
}

async function oauthSession() {
	const userId = await testAdminId()
	const { token } = await identity.createSession(userId)
	return { cookie: `${identity.SESSION_COOKIE}=${token}`, sessionTokenHash: hashOpaqueToken(token), token, userId }
}

async function authorizeViaHttp(
	agentId: string,
	serverId: string,
	cookie: string,
	origin = "http://localhost",
): Promise<{ authorizationUrl: string; response: Response }> {
	const response = await app.request(`/api/agents/${agentId}/mcp-servers/${serverId}/oauth/authorize`, {
		headers: { Cookie: cookie, Origin: origin },
		method: "POST",
	})
	expect(response.status).toBe(200)
	const body = (await response.json()) as { authorizationUrl: string }
	return { authorizationUrl: body.authorizationUrl, response }
}

async function approveAtProvider(authorizationUrl: string): Promise<URL> {
	const browserResponse = await fetch(authorizationUrl, { redirect: "manual" })
	expect(browserResponse.status).toBe(302)
	return new URL(browserResponse.headers.get("location") ?? "")
}

async function callbackViaHttp(agentId: string, serverId: string, cookie: string, callbackUrl: URL): Promise<Response> {
	return app.request(`${callbackUrl.pathname}${callbackUrl.search}`, { headers: { Cookie: cookie } })
}

beforeEach(async () => {
	await sql`TRUNCATE TABLE mcp_server CASCADE`
	await sql`TRUNCATE TABLE blacklist_word, agent CASCADE`
})

describe("mcp schema constraints", () => {
	/** Structure only: these rows never decrypt, they only have to satisfy the jsonb column. */
	const secret = { ciphertext: "c", nonce: "n", tag: "t", version: 1 as const }
	type McpInsert = typeof mcpServer.$inferInsert
	type Columns = Partial<McpInsert>

	// The constraint lives in generated migration SQL nobody reads line by line, so the whole
	// accept/reject matrix stays executable here: a stdio row's null authMode makes
	// `authMode = 'headers'` evaluate to null rather than false, and a check whose result is null
	// passes — without the full table a future migration could silently admit corrupt rows.
	const rejected: Array<[string, Columns]> = [
		["http carrying a command", { transport: "http", url: UNREACHABLE_URL, authMode: "none", command: "npx" }],
		["http with no address", { transport: "http", authMode: "none" }],
		["http carrying arguments", { transport: "http", url: UNREACHABLE_URL, authMode: "none", args: ["x"] }],
		["stdio with an auth mode", { transport: "stdio", command: "npx", authMode: "none" }],
		["stdio with headers", { transport: "stdio", command: "npx", headers: { a: secret } }],
		["stdio with no command", { transport: "stdio" }],
		["none carrying headers", { transport: "http", url: UNREACHABLE_URL, authMode: "none", headers: { a: secret } }],
		["headers with no headers", { transport: "http", url: UNREACHABLE_URL, authMode: "headers" }],
		["oauth carrying headers", { transport: "http", url: UNREACHABLE_URL, authMode: "oauth", headers: { a: secret } }],
		["none carrying oauth tokens", { transport: "http", url: UNREACHABLE_URL, authMode: "none", oauthTokens: secret }],
		[
			"headers carrying oauth tokens",
			{
				transport: "http",
				url: UNREACHABLE_URL,
				authMode: "headers",
				headers: { a: secret },
				oauthTokens: secret,
			},
		],
	]

	for (const [label, columns] of rejected) {
		it(`rejects ${label}`, async () => {
			const agentId = await createAgent()
			await expectCheckViolation(
				db.insert(mcpServer).values({ id: "probe", agentId, name: "probe", ...columns } as McpInsert),
			)
		})
	}

	const accepted: Array<[string, Columns]> = [
		["http with no headers", { transport: "http", url: UNREACHABLE_URL, authMode: "none" }],
		["oauth with no stored authorization", { transport: "http", url: UNREACHABLE_URL, authMode: "oauth" }],
		["oauth with stored tokens", { transport: "http", url: UNREACHABLE_URL, authMode: "oauth", oauthTokens: secret }],
		["stdio with a command and arguments", { transport: "stdio", command: "npx", args: ["-y", "srv"] }],
	]

	for (const [label, columns] of accepted) {
		it(`accepts ${label}`, async () => {
			const agentId = await createAgent()
			await db.insert(mcpServer).values({ id: "probe", agentId, name: "probe", ...columns } as McpInsert)

			expect(await db.select({ id: mcpServer.id }).from(mcpServer).where(eq(mcpServer.id, "probe"))).toEqual([
				{ id: "probe" },
			])
		})
	}
})

describe("mcp server lifecycle", () => {
	it("keeps an unreachable connection configured, with no tools to show for it", async () => {
		const agentId = await createAgent()

		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			headers: { "X-API-Key": "secret-value" },
		})

		expect(created.isWorking).toBe(false)
		expect(created.tools).toEqual([])
		expect(created.url).toBe(UNREACHABLE_URL)
		// The value is named but never returned.
		expect(created.headers).toEqual([{ name: "X-API-Key", hasValue: true }])
		expect(JSON.stringify(created)).not.toContain("secret-value")
	})

	it("rejects a duplicate name within one agent but not across two", async () => {
		const first = await createAgent()
		const second = await createAgent()

		await service.createServer(first, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "none",
		})

		await expect(
			service.createServer(first, {
				name: "stock",
				transport: "http",
				url: UNREACHABLE_URL,
				authMode: "none",
			}),
		).rejects.toBeInstanceOf(service.DuplicateMcpServerNameError)
		await expect(
			service.createServer(second, {
				name: "Stock",
				transport: "http",
				url: UNREACHABLE_URL,
				authMode: "none",
			}),
		).resolves.toMatchObject({ name: "Stock" })
	})

	it.each(["Obchodník", "🔥 Shop", "库存"])(
		"rejects the non-ASCII name %s instead of mangling it into underscores",
		async (name) => {
			const agentId = await createAgent()
			await expect(
				service.createServer(agentId, { name, transport: "http", url: UNREACHABLE_URL, authMode: "none" }),
			).rejects.toBeInstanceOf(service.InvalidMcpServerNameError)
		},
	)

	it("rejects a reserved header name and a non-http address", async () => {
		const agentId = await createAgent()

		await expect(
			service.createServer(agentId, {
				name: "Reserved",
				transport: "http",
				url: UNREACHABLE_URL,
				authMode: "headers",
				headers: { "MCP-Session-Id": "x" },
			}),
		).rejects.toBeInstanceOf(service.InvalidMcpServerError)
		await expect(
			service.createServer(agentId, {
				name: "Bad scheme",
				transport: "http",
				url: "file:///etc/passwd",
				authMode: "none",
			}),
		).rejects.toBeInstanceOf(service.InvalidMcpServerError)
	})

	it("rejects a stale revision but not a write made since the read", async () => {
		const agentId = await createAgent()
		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "none",
		})
		const body = { transport: "http" as const, url: UNREACHABLE_URL, authMode: "none" as const }

		await service.setServerDisabled(agentId, created.id, true)

		// A probe or token refresh moves updatedAt but not revision, so this still applies.
		await expect(
			service.updateServer(agentId, created.id, {
				...body,
				name: "Renamed",
				expectedRevision: created.revision,
			}),
		).resolves.toMatchObject({ name: "Renamed", isDisabled: true })
		await expect(
			service.updateServer(agentId, created.id, {
				...body,
				name: "Again",
				expectedRevision: created.revision,
			}),
		).rejects.toBeInstanceOf(service.RevisionConflictError)
	})

	it("preserves a stored secret that an update does not mention", async () => {
		const agentId = await createAgent()
		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			headers: { "X-API-Key": "secret-value" },
		})

		// The dashboard never sees the value, so a rename cannot send it back.
		const renamed = await service.updateServer(agentId, created.id, {
			name: "Stock v2",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			expectedRevision: created.revision,
		})

		expect(renamed.headers).toEqual([{ name: "X-API-Key", hasValue: true }])
		const [row] = await db.select({ headers: mcpServer.headers }).from(mcpServer).where(eq(mcpServer.id, created.id))
		expect(JSON.stringify(row?.headers)).not.toContain("secret-value")
	})

	it("deletes a stored secret the operator explicitly removed", async () => {
		const agentId = await createAgent()
		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			headers: { "X-API-Key": "secret-value", "X-Other": "other-value" },
		})

		const updated = await service.updateServer(agentId, created.id, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			headers: { "X-API-Key": "rotated-value" },
			deleteHeaders: ["X-Other"],
			expectedRevision: created.revision,
		})

		expect(updated.headers).toEqual([{ name: "X-API-Key", hasValue: true }])
		const [row] = await db.select({ headers: mcpServer.headers }).from(mcpServer).where(eq(mcpServer.id, created.id))
		expect(Object.keys(row?.headers ?? {})).toEqual(["X-API-Key"])
	})

	describe("deployment stdio gate", () => {
		it("rejects new stdio servers but keeps allowing internal HTTP servers", async () => {
			const agentId = await createAgent()
			const restore = disableStdio()
			try {
				await expect(
					service.createServer(agentId, {
						name: "Legacy tools",
						transport: "stdio",
						command: "talqo-does-not-exist",
						args: ["-la"],
					}),
				).rejects.toBeInstanceOf(service.McpStdioDisabledError)

				// Only stdio is gated; self-hosted MCPs on internal addresses are intended.
				const created = await service.createServer(agentId, {
					name: "Internal tools",
					transport: "http",
					url: "http://127.0.0.1:1/mcp",
					authMode: "none",
				})
				expect(created.transport).toBe("http")
			} finally {
				restore()
			}
		})

		it("never spawns servers configured before the gate was enabled", async () => {
			const agentId = await createAgent()
			const legacy = await service.createServer(agentId, {
				name: "Legacy tools",
				transport: "stdio",
				command: "talqo-does-not-exist",
				args: ["-la"],
			})
			// Only servers with a discovered tool snapshot are ever connected.
			await db
				.update(mcpServer)
				.set({ tools: [{ name: "lookup", description: "", enabled: true }] })
				.where(eq(mcpServer.id, legacy.id))
			const cookie = await memberSession(["agents:read", "agents:manage"])

			const restore = disableStdio()
			const logged = spyOn(console, "error").mockImplementation(() => undefined)
			try {
				const response = await app.request(`/api/agents/${agentId}/mcp-servers`, { headers: { Cookie: cookie } })
				expect(response.status).toBe(200)
				expect(await response.json()).toMatchObject({
					stdioAllowed: false,
					servers: [{ id: legacy.id, isWorking: false }],
				})
				await expect(service.setServerDisabled(agentId, legacy.id, false)).rejects.toBeInstanceOf(
					service.McpStdioDisabledError,
				)
				const opened = await service.openTools(agentId, new AbortController().signal)
				try {
					expect(opened.tools).toEqual({})
					expect(opened.degradedServers).toBe(1)
				} finally {
					await opened.close()
				}
				const degraded = logged.mock.calls.map((call): unknown => call[1]).find(Boolean) as { error?: unknown }
				expect(String(degraded.error)).toMatch(/disabled/)
			} finally {
				logged.mockRestore()
				restore()
			}
		})
	})

	it("switches a connection from http to stdio and back", async () => {
		const agentId = await createAgent()
		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "none",
		})

		const switched = await service.updateServer(agentId, created.id, {
			name: "Stock",
			transport: "stdio",
			command: "talqo-does-not-exist",
			args: ["-la"],
			expectedRevision: created.revision,
		})

		expect(switched.transport).toBe("stdio")
		expect(switched.command).toBe("talqo-does-not-exist")
		expect(switched.url).toBeNull()
		expect(switched.authMode).toBeNull()

		const restored = await service.updateServer(agentId, created.id, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "none",
			expectedRevision: switched.revision,
		})

		expect(restored.transport).toBe("http")
		expect(restored.url).toBe(UNREACHABLE_URL)
		expect(restored.command).toBeNull()
	})

	it("applies a tool toggle sent through the update route", async () => {
		const agentId = await createAgent()
		const manager = await memberSession(["agents:manage"])
		const created = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "none",
		})
		await db
			.update(mcpServer)
			.set({
				tools: [
					{ name: "get_stock", description: "", enabled: true },
					{ name: "get_price", description: "", enabled: true },
				],
			})
			.where(eq(mcpServer.id, created.id))

		// The dashboard toggles through PUT, not the service: the route used to drop the list.
		const response = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, {
			method: "PUT",
			headers: { Cookie: manager, "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Stock",
				expectedRevision: created.revision,
				server: { transport: "http", url: UNREACHABLE_URL, authMode: "none" },
				tools: [
					{ name: "get_stock", enabled: true },
					{ name: "get_price", enabled: false },
				],
			}),
		})

		expect(response.status).toBe(200)
		const json = (await response.json()) as {
			server: { tools: Array<{ description: string; name: string; enabled: boolean }> }
		}
		expect(json.server.tools).toEqual([
			{ name: "get_stock", description: "", enabled: true },
			{ name: "get_price", description: "", enabled: false },
		])
	})

	it("excludes a disabled connection from tool resolution", async () => {
		const { agentId, created } = await createStockServer()

		const controller = new AbortController()
		await service.setServerDisabled(agentId, created.id, true)

		const disabled = await service.openTools(agentId, controller.signal)
		expect(disabled.tools).toEqual({})
		expect(disabled.degradedServers).toBe(0)
		await disabled.close()
		// Reaching here at all proves the server was never contacted while disabled.
		await service.setServerDisabled(agentId, created.id, false)
	})

	it("counts an enabled connection that fails to open as degraded", async () => {
		const { agentId } = await createStockServer()
		const logged = spyOn(console, "error").mockImplementation(() => undefined)

		try {
			const connection = await service.openTools(agentId, new AbortController().signal)
			expect(connection.degradedServers).toBe(1)
			await connection.close()
		} finally {
			logged.mockRestore()
		}
	})

	it("reports discovered tools and whether an update changed the endpoint", async () => {
		const agentId = await createAgent()
		const fields: Annotation = {}
		const report = (annotation: Annotation) => Object.assign(fields, annotation)
		const body = { transport: "http" as const, url: UNREACHABLE_URL, authMode: "none" as const }

		const created = await service.createServer(agentId, { ...body, name: "Stock" }, report)
		expect(fields).toEqual({ "mcp.tools_discovered": 0 })

		const renamed = await service.updateServer(
			agentId,
			created.id,
			{ ...body, name: "Renamed", expectedRevision: created.revision },
			report,
		)
		expect(fields["mcp.endpoint_changed"]).toBe(false)

		await service.updateServer(
			agentId,
			created.id,
			{ ...body, url: `${UNREACHABLE_URL}/other`, name: "Renamed", expectedRevision: renamed.revision },
			report,
		)
		expect(fields["mcp.endpoint_changed"]).toBe(true)
	})

	it("deletes a connection's secrets with the agent", async () => {
		const agentId = await createAgent()
		await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			url: UNREACHABLE_URL,
			authMode: "headers",
			headers: { "X-API-Key": "secret-value" },
		})

		await agent.deleteAgent(agentId)

		expect(await db.select({ id: mcpServer.id }).from(mcpServer)).toEqual([])
	})

	it("gives a read-only member the list and refuses every mutation", async () => {
		const agentId = await createAgent()
		const reader = await memberSession(["agents:read"])

		const listed = await app.request(`/api/agents/${agentId}/mcp-servers`, { headers: { Cookie: reader } })
		expect(listed.status).toBe(200)

		const body = { name: "Stock", server: { transport: "http", url: UNREACHABLE_URL, authMode: "none" } }
		for (const [method, path] of [
			["POST", `/api/agents/${agentId}/mcp-servers`],
			["PUT", `/api/agents/${agentId}/mcp-servers/any`],
			["DELETE", `/api/agents/${agentId}/mcp-servers/any`],
			["POST", `/api/agents/${agentId}/mcp-servers/any/probe`],
			["POST", `/api/agents/${agentId}/mcp-servers/any/disable`],
			["POST", `/api/agents/${agentId}/mcp-servers/any/oauth/authorize`],
		] as const) {
			const response = await app.request(path, {
				method,
				headers: { Cookie: reader, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			})
			expect(response.status).toBe(403)
		}
	})
})

describe("http connections", () => {
	/** Bare JSON-RPC over POST; the SDK client accepts plain JSON where the server sends no events. */
	it("discovers tools from a working http server", async () => {
		const stub = Bun.serve({
			port: 0,
			async fetch(request) {
				// The client opens a GET event stream for server-initiated messages; the stub has none.
				if (request.method !== "POST") return new Response(null, { status: 405 })
				const body = (await request.json()) as { id?: unknown; method?: string; params?: { protocolVersion?: string } }
				const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result })
				if (body.method === "initialize")
					return reply({
						protocolVersion: body.params?.protocolVersion ?? "2025-06-18",
						capabilities: { tools: {} },
						serverInfo: { name: "stub", version: "0" },
					})
				if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
				if (body.method === "tools/list")
					return reply({
						tools: [
							{
								name: "stub_lookup",
								description: "Looks things up",
								inputSchema: { type: "object", properties: {}, additionalProperties: false },
							},
						],
					})
				return Response.json(
					{ jsonrpc: "2.0", id: body.id, error: { code: -32_601, message: "unknown method" } },
					{ status: 404 },
				)
			},
		})
		try {
			const agentId = await createAgent()
			const created = await service.createServer(agentId, {
				name: "Stub",
				transport: "http",
				url: `http://127.0.0.1:${stub.port}/mcp`,
				authMode: "none",
			})

			expect(created.isWorking).toBe(true)
			expect(created.tools).toEqual([{ name: "stub_lookup", description: "Looks things up", enabled: true }])
		} finally {
			await stub.stop()
		}
	})
})

describe("oauth connections", () => {
	it("replaces unfinished OAuth setup when retrying the name with header authentication", async () => {
		const agentId = await createAgent()
		const draft = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			authMode: "oauth",
			url: UNREACHABLE_URL,
		})
		const saved = await service.createServer(agentId, {
			name: "Stock",
			transport: "http",
			authMode: "headers",
			headers: { "X-API-Key": "secret-value" },
			url: UNREACHABLE_URL,
		})
		expect(await service.listServers(agentId)).toEqual([saved])
		await expect(service.getServer(agentId, draft.id)).rejects.toMatchObject({ problemCode: "mcp-server-not-found" })
	})

	it("starts sign-in from Add and lets abandoned setup be replaced without saving a duplicate", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const request = {
				method: "POST",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "OAuth tools",
					server: { transport: "http", authMode: "oauth", url: fixture.mcpUrl() },
				}),
			}
			const first = await app.request(`/api/agents/${agentId}/mcp-servers`, request)
			expect(first.status).toBe(201)
			const firstBody = (await first.json()) as { authorizationUrl: string }
			expect(Object.keys(firstBody)).toEqual(["authorizationUrl"])
			const oldCallback = await approveAtProvider(firstBody.authorizationUrl)
			expect(await service.listServers(agentId)).toEqual([])

			const retry = await app.request(`/api/agents/${agentId}/mcp-servers`, request)
			expect(retry.status).toBe(201)
			const { authorizationUrl } = (await retry.json()) as { authorizationUrl: string }
			await app.request(`${oldCallback.pathname}${oldCallback.search}`, { headers: { Cookie: cookie } })
			expect(await service.listServers(agentId)).toEqual([])
			const callback = await approveAtProvider(authorizationUrl)
			await app.request(`${callback.pathname}${callback.search}`, { headers: { Cookie: cookie } })
			expect(await service.listServers(agentId)).toMatchObject([
				{ name: "OAuth tools", needsAuthorization: false, isWorking: true, revision: 1 },
			])
		} finally {
			await fixture.stop()
		}
	})

	it("keeps an existing connection unchanged until an OAuth edit is approved", async () => {
		const fixture = createOAuthFixture()
		try {
			const { agentId, created } = await createStockServer()
			const { cookie } = await oauthSession()
			const before = await service.getServer(agentId, created.id)
			const request = {
				method: "PUT",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Authorized stock",
					expectedRevision: before.revision,
					server: { transport: "http", authMode: "oauth", url: fixture.mcpUrl() },
				}),
			}
			fixture.state.deny = true
			const denied = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, request)
			expect(denied.status).toBe(200)
			const deniedBody = (await denied.json()) as { authorizationUrl: string }
			expect(await service.getServer(agentId, created.id)).toEqual(before)
			const deniedCallback = await approveAtProvider(deniedBody.authorizationUrl)
			await callbackViaHttp(agentId, created.id, cookie, deniedCallback)
			expect(await service.getServer(agentId, created.id)).toEqual(before)

			fixture.state.deny = false
			const failedExchange = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, request)
			const failedBody = (await failedExchange.json()) as { authorizationUrl: string }
			const failedCallback = await approveAtProvider(failedBody.authorizationUrl)
			fixture.state.expectedSecret = "rotated-secret"
			const failedResponse = await callbackViaHttp(agentId, created.id, cookie, failedCallback)
			expect(failedResponse.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp&mcpOAuth=failed`)
			expect(await service.getServer(agentId, created.id)).toEqual(before)

			fixture.state.expectedSecret = "dynamic-secret"
			const approved = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, request)
			const approvedBody = (await approved.json()) as { authorizationUrl: string }
			const approvedCallback = await approveAtProvider(approvedBody.authorizationUrl)
			await callbackViaHttp(agentId, created.id, cookie, approvedCallback)
			expect(await service.getServer(agentId, created.id)).toMatchObject({
				name: "Authorized stock",
				authMode: "oauth",
				needsAuthorization: false,
				isWorking: true,
				revision: before.revision + 1,
				url: fixture.mcpUrl(),
			})
		} finally {
			await fixture.stop()
		}
	})

	it("reports an OAuth save conflict without overwriting an edit made during sign-in", async () => {
		const fixture = createOAuthFixture()
		try {
			const { agentId, created } = await createStockServer()
			const { cookie, sessionTokenHash, userId } = await oauthSession()
			const started = await service.updateConnection(
				agentId,
				created.id,
				{
					name: "Authorized stock",
					transport: "http",
					authMode: "oauth",
					url: fixture.mcpUrl(),
					expectedRevision: created.revision,
				},
				{ fallbackOrigin: "http://localhost", sessionTokenHash, userId },
			)
			if (!("authorizationUrl" in started)) throw new Error("expected sign-in before saving")
			const callback = await approveAtProvider(started.authorizationUrl)
			const renamed = await service.updateServer(agentId, created.id, {
				name: "Renamed during sign-in",
				transport: "http",
				authMode: "none",
				url: UNREACHABLE_URL,
				expectedRevision: created.revision,
			})
			const response = await callbackViaHttp(agentId, created.id, cookie, callback)
			expect(response.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp&mcpOAuth=failed`)
			expect(await service.getServer(agentId, created.id)).toEqual(renamed)
		} finally {
			await fixture.stop()
		}
	})

	it("saves only after authorization, refreshes, and deletes the connection with its credentials", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Account tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			expect(created.needsAuthorization).toBe(true)
			expect(created.tools).toEqual([])
			expect(fixture.state.registerCalls).toBe(0)
			expect(await service.listServers(agentId)).toEqual([])
			await expect(service.getServer(agentId, created.id)).rejects.toMatchObject({
				problemCode: "mcp-server-not-found",
			})
			const prematureSave = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, {
				method: "PUT",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Account tools",
					server: { transport: "http", authMode: "oauth", url: fixture.mcpUrl() },
					expectedRevision: 0,
				}),
			})
			expect(prematureSave.status).toBe(404)
			const beforeConsent = await service.openTools(agentId, new AbortController().signal)
			expect(beforeConsent.tools).toEqual({})
			expect(beforeConsent.degradedServers).toBe(0)
			await beforeConsent.close()

			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			const callbackUrl = await approveAtProvider(authorizationUrl)
			expect(fixture.state.lastResource).toBe(fixture.mcpUrl().replace(/\/$/, ""))

			const callbackResponse = await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(callbackResponse.status).toBe(302)
			expect(callbackResponse.headers.get("cache-control")).toBe("no-store")
			expect(callbackResponse.headers.get("referrer-policy")).toBe("no-referrer")
			const location = callbackResponse.headers.get("location") ?? ""
			expect(location).toBe(`/dashboard/agent/${agentId}?tab=mcp`)
			expect(location).not.toContain("code-1")
			expect(location).not.toContain("access-1")

			const connected = await service.getServer(agentId, created.id)
			expect(connected.needsAuthorization).toBe(false)
			expect(connected.revision).toBe(1)
			expect(await service.listServers(agentId)).toEqual([connected])
			expect(connected.tools).toEqual([{ description: "Looks things up", enabled: true, name: "stub_lookup" }])
			expect(JSON.stringify(connected)).not.toContain("dynamic-secret")
			expect(JSON.stringify(connected)).not.toContain("access-1")
			expect(fixture.state.registerCalls).toBe(1)

			const opened = await service.openTools(agentId, new AbortController().signal)
			try {
				expect(Object.keys(opened.tools)).toEqual(["Account_tools__stub_lookup"])
				expect(await runOnlyTool(opened)).toEqual({ authorization: "Bearer access-1" })
			} finally {
				await opened.close()
			}

			await refreshAfterRevocation(agentId, fixture.state)
			expect(fixture.state.refreshCalls).toBe(1)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })

			const replay = await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(replay.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp&mcpOAuth=failed`)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })

			await service.deleteServer(agentId, created.id)
			await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(await service.listServers(agentId)).toEqual([])
			expect(await db.select().from(mcpServer).where(eq(mcpServer.id, created.id))).toEqual([])
			const afterDelete = await service.openTools(agentId, new AbortController().signal)
			try {
				expect(afterDelete.tools).toEqual({})
				expect(afterDelete.degradedServers).toBe(0)
			} finally {
				await afterDelete.close()
			}
		} finally {
			await fixture.stop()
		}
	})

	it("form-encodes client_secret_basic credentials for authorization and refresh", async () => {
		const fixture = createOAuthFixture()
		try {
			fixture.state.requireBasicAuth = true
			fixture.state.expectedClientId = "client:+%& café"
			fixture.state.expectedSecret = "secret:+%& čaj"
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Basic auth tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			const callbackUrl = await approveAtProvider(authorizationUrl)
			const callbackResponse = await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(callbackResponse.status).toBe(302)
			expect(callbackResponse.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp`)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })
			expect(fixture.state.lastClientAuth).toBe("basic")

			await refreshAfterRevocation(agentId, fixture.state)
			expect(fixture.state.refreshCalls).toBe(1)
			expect(fixture.state.lastClientAuth).toBe("basic")
		} finally {
			await fixture.stop()
		}
	})

	it("redirects to the dashboard when the callback names a missing connection", async () => {
		const agentId = await createAgent()
		const { cookie } = await oauthSession()
		const response = await app.request(
			`/api/agents/${agentId}/mcp-servers/${crypto.randomUUID()}/oauth/callback?code=code-1&state=x`,
			{ headers: { Cookie: cookie } },
		)
		expect(response.status).toBe(302)
		expect(response.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp&mcpOAuth=failed`)
	})

	it("does not save a denied setup and does not consume an attempt on a wrong state", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie, sessionTokenHash, userId } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Retry tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			fixture.state.deny = true
			const denied = await authorizeViaHttp(agentId, created.id, cookie)
			const deniedCallback = await approveAtProvider(denied.authorizationUrl)
			const deniedResponse = await callbackViaHttp(agentId, created.id, cookie, deniedCallback)
			expect(deniedResponse.headers.get("location")).toBe(`/dashboard/agent/${agentId}?tab=mcp&mcpOAuth=failed`)
			expect(await service.listServers(agentId)).toEqual([])
			expect(await db.select().from(mcpServer).where(eq(mcpServer.id, created.id))).toEqual([])

			fixture.state.deny = false
			const retried = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Retry tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const retry = await authorizeViaHttp(agentId, retried.id, cookie)
			const retryCallback = await approveAtProvider(retry.authorizationUrl)
			await service.handleMcpOAuthCallback(agentId, retried.id, {
				code: "code-1",
				sessionTokenHash,
				state: "not-the-state",
				userId,
			})
			await service.handleMcpOAuthCallback(agentId, retried.id, {
				code: retryCallback.searchParams.get("code") ?? undefined,
				iss: retryCallback.searchParams.get("iss") ?? undefined,
				sessionTokenHash,
				state: retryCallback.searchParams.get("state") ?? undefined,
				userId,
			})
			expect(await service.getServer(agentId, retried.id)).toMatchObject({ needsAuthorization: false })
			const [after] = await db
				.select({ pending: mcpServer.oauthPending })
				.from(mcpServer)
				.where(eq(mcpServer.id, retried.id))
			expect(after?.pending).toBeNull()
		} finally {
			await fixture.stop()
		}
	})

	it("keeps tokens rotated after a failed refresh reads the stored credentials", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Concurrent refresh tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			await callbackViaHttp(agentId, created.id, cookie, await approveAtProvider(authorizationUrl))
			fixture.state.validAccessToken = "revoked"
			fixture.state.rejectRefresh = true
			const updateOAuth = repository.updateOAuth
			using _ = spyOn(repository, "updateOAuth").mockImplementation(async (...args) => {
				if (args[1].oauthTokens === null) {
					fixture.state.rejectRefresh = false
					await refreshAfterRevocation(agentId, fixture.state)
				}
				return updateOAuth(...args)
			})
			const opened = await service.openTools(agentId, new AbortController().signal)
			try {
				expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })
				expect(opened.degradedServers).toBe(0)
				expect(await runOnlyTool(opened)).toEqual({ authorization: `Bearer ${fixture.state.validAccessToken}` })
			} finally {
				await opened.close()
			}
		} finally {
			await fixture.stop()
		}
	})

	it("re-registers unreadable client credentials when reconnecting", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Recover account tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			await callbackViaHttp(agentId, created.id, cookie, await approveAtProvider(authorizationUrl))
			const oldVault = createCredentialVault(Buffer.alloc(32, 2).toString("base64url"), "talqo:mcp-credentials:v1")
			await db
				.update(mcpServer)
				.set({
					oauthClientInfo: oldVault.encrypt(
						{ client_id: "old-client", client_secret: "old-secret" },
						{ purpose: "oauth-client-info", serverId: created.id },
					),
					oauthTokens: null,
				})
				.where(eq(mcpServer.id, created.id))
			const reconnected = await authorizeViaHttp(agentId, created.id, cookie)
			expect(fixture.state.registerCalls).toBe(2)
			await callbackViaHttp(agentId, created.id, cookie, await approveAtProvider(reconnected.authorizationUrl))
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false, isWorking: true })
		} finally {
			await fixture.stop()
		}
	})

	it("clears stored tokens when refresh is rejected", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Refresh tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			const callbackUrl = await approveAtProvider(authorizationUrl)
			await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })

			fixture.state.validAccessToken = "revoked"
			fixture.state.rejectRefresh = true
			const opened = await service.openTools(agentId, new AbortController().signal)
			try {
				expect(opened.degradedServers).toBe(1)
			} finally {
				await opened.close()
			}
			expect(fixture.state.refreshCalls).toBe(1)
			const expired = await service.getServer(agentId, created.id)
			expect(expired).toMatchObject({ needsAuthorization: true, isWorking: false })
			const toggled = await app.request(`/api/agents/${agentId}/mcp-servers/${created.id}`, {
				method: "PUT",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({
					name: expired.name,
					expectedRevision: expired.revision,
					server: { transport: "http", authMode: "oauth", url: fixture.mcpUrl() },
					tools: [{ name: "stub_lookup", enabled: false }],
				}),
			})
			expect(toggled.status).toBe(200)
			expect(await toggled.json()).toMatchObject({
				server: { needsAuthorization: true, tools: [{ name: "stub_lookup", enabled: false }] },
			})
			const reconnected = await authorizeViaHttp(agentId, created.id, cookie)
			fixture.state.rejectRefresh = false
			const reconnectCallback = await approveAtProvider(reconnected.authorizationUrl)
			await callbackViaHttp(agentId, created.id, cookie, reconnectCallback)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false, isWorking: true })
		} finally {
			await fixture.stop()
		}
	})

	it("discards a failed setup so retry can use the same name", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie, sessionTokenHash, userId } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Broken provider tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			fixture.state.omitChallengeSupport = true
			await expect(
				service.startMcpOAuth(agentId, created.id, {
					fallbackOrigin: "http://localhost",
					sessionTokenHash,
					userId,
				}),
			).rejects.toThrow("could not be started")
			expect(fixture.state.registerCalls).toBe(1)
			expect(await service.listServers(agentId)).toEqual([])
			expect(await db.select().from(mcpServer).where(eq(mcpServer.id, created.id))).toEqual([])

			fixture.state.omitChallengeSupport = false
			const retried = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Broken provider tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const retry = await authorizeViaHttp(agentId, retried.id, cookie)
			expect(retry.response.status).toBe(200)
			expect(fixture.state.registerCalls).toBe(2)
		} finally {
			await fixture.stop()
		}
	})

	it("keeps the newer attempt when an earlier concurrent start fails", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie, sessionTokenHash, userId } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Concurrent tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			fixture.state.omitChallengeSupport = true
			fixture.state.firstRegistrationDelayMs = 300
			const first = service
				.startMcpOAuth(agentId, created.id, { fallbackOrigin: "http://localhost", sessionTokenHash, userId })
				.then(
					() => null,
					(error: unknown) => error,
				)
			for (let attempt = 0; attempt < 100 && fixture.state.registerCalls === 0; attempt++) await Bun.sleep(10)
			expect(fixture.state.registerCalls).toBe(1)

			fixture.state.omitChallengeSupport = false
			const second = await service.startMcpOAuth(agentId, created.id, {
				fallbackOrigin: "http://localhost",
				sessionTokenHash,
				userId,
			})
			const firstError = await first
			expect(firstError).toBeInstanceOf(Error)
			expect((firstError as Error).message).toContain("could not be started")

			const callbackUrl = await approveAtProvider(second.authorizationUrl)
			await callbackViaHttp(agentId, created.id, cookie, callbackUrl)
			expect(await service.getServer(agentId, created.id)).toMatchObject({ needsAuthorization: false })
		} finally {
			await fixture.stop()
		}
	})

	it("falls back to the request origin for an unclean Origin header", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Origin tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie, "https://evil.example/path")
			const redirectUri = new URL(authorizationUrl).searchParams.get("redirect_uri") ?? ""
			expect(decodeURIComponent(redirectUri)).toContain("http://localhost")
			expect(decodeURIComponent(redirectUri)).not.toContain("evil.example")
		} finally {
			await fixture.stop()
		}
	})

	it("rejects a callback from another browser session without consuming the attempt", async () => {
		const fixture = createOAuthFixture()
		try {
			const agentId = await createAgent()
			const { cookie, userId } = await oauthSession()
			const created = await service.createServer(agentId, {
				authMode: "oauth",
				name: "Session tools",
				transport: "http",
				url: fixture.mcpUrl(),
			})
			const { authorizationUrl } = await authorizeViaHttp(agentId, created.id, cookie)
			const callbackUrl = await approveAtProvider(authorizationUrl)
			await service.handleMcpOAuthCallback(agentId, created.id, {
				code: callbackUrl.searchParams.get("code") ?? undefined,
				iss: callbackUrl.searchParams.get("iss") ?? undefined,
				sessionTokenHash: hashOpaqueToken("another-session"),
				state: callbackUrl.searchParams.get("state") ?? undefined,
				userId,
			})
			const [pending] = await db
				.select({ pending: mcpServer.oauthPending })
				.from(mcpServer)
				.where(eq(mcpServer.id, created.id))
			expect(pending?.pending).not.toBeNull()
		} finally {
			await fixture.stop()
		}
	})
})

const isRunning = async (pid: number) => Bun.file(`/proc/${pid}/stat`).exists()

/** close() kills the child; the reaping is asynchronous, so poll rather than sleep a fixed amount. */
async function waitUntilStopped(pid: number): Promise<boolean> {
	for (let attempt = 0; attempt < 40; attempt++) {
		if (!(await isRunning(pid))) return true
		await Bun.sleep(25)
	}
	return false
}

/** Invokes the single resolved tool and unwraps the MCP content envelope. */
async function refreshAfterRevocation(
	agentId: string,
	state: ReturnType<typeof createOAuthFixture>["state"],
): Promise<void> {
	state.validAccessToken = "revoked"
	const refreshed = await service.openTools(agentId, new AbortController().signal)
	try {
		expect(await runOnlyTool(refreshed)).toEqual({ authorization: "Bearer access-2" })
	} finally {
		await refreshed.close()
	}
}

async function runOnlyTool(connection: service.OpenTools): Promise<Record<string, unknown>> {
	const [result] = await Promise.all(
		Object.values(connection.tools).map((tool) =>
			(tool as { execute?: (args: unknown, options: unknown) => Promise<unknown> }).execute?.(
				{},
				{ toolCallId: "1", messages: [] },
			),
		),
	)
	const content = (result as { content: Array<{ text: string }> }).content
	return JSON.parse(content[0]!.text) as Record<string, unknown>
}

/** Invokes the single resolved tool with arguments and returns its unwrapped payload. */
async function runTool(connection: service.OpenTools, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	const [result] = await Promise.all(
		Object.values(connection.tools).map((tool) =>
			(tool as { execute?: (args: unknown, options: unknown) => Promise<unknown> }).execute?.(args, {
				toolCallId: "1",
				messages: [],
			}),
		),
	)
	const content = (result as { content: Array<{ text: string }> }).content
	return JSON.parse(content[0]!.text) as Record<string, unknown>
}

describe("stdio connections", () => {
	const DEMO_SCRIPT = `${import.meta.dir}/../../../test-fixtures/mcp-demo-server.ts`

	async function createDemo(agentId: string, overrides: { env?: Record<string, string> } = {}) {
		return service.createServer(agentId, {
			name: "Demo shop",
			transport: "stdio",
			command: process.execPath,
			args: [DEMO_SCRIPT],
			env: {},
			...overrides,
		})
	}

	it("discovers the demo server's tools on create", async () => {
		const agentId = await createAgent()

		const created = await createDemo(agentId)

		expect(created.isWorking).toBe(true)
		expect(created.tools.map(({ name }) => name)).toEqual(["get_stock_level", "list_orders", "report_environment"])
		// Adding a connection enables everything it offers; the operator turns off what it should not use.
		expect(created.tools.every((tool) => tool.enabled)).toBe(true)
	})

	it("resolves callable tools that return the server's own answer", async () => {
		const agentId = await createAgent()
		await createDemo(agentId)
		await db
			.update(mcpServer)
			.set({ tools: [{ name: "get_stock_level", description: "", enabled: true }] })
			.where(eq(mcpServer.name, "Demo shop"))

		const connection = await service.openTools(agentId, new AbortController().signal)
		try {
			expect(Object.keys(connection.tools)).toEqual(["Demo_shop__get_stock_level"])

			expect(await runTool(connection, { sku: "TALQO-TEA-001" })).toMatchObject({
				name: "Earl Grey, 100 bags",
				inStock: 42,
			})
		} finally {
			await connection.close()
		}
	})

	it("stops the child process on close, and tolerates a second close", async () => {
		const agentId = await createAgent()
		await createDemo(agentId)
		await db
			.update(mcpServer)
			.set({ tools: [{ name: "report_environment", description: "", enabled: true }] })
			.where(eq(mcpServer.name, "Demo shop"))

		const connection = await service.openTools(agentId, new AbortController().signal)
		const pid = (await runOnlyTool(connection)).pid as number
		expect(pid).toBeGreaterThan(0)
		expect(await isRunning(pid)).toBe(true)

		await connection.close()
		// Both an aborted and a throwing generation reach close, so it must be safe to repeat.
		await connection.close()

		expect(await waitUntilStopped(pid)).toBe(true)
	})

	it("never exposes Talqo's own secrets to an operator-chosen program", async () => {
		const agentId = await createAgent()
		await createDemo(agentId, { env: { DEMO_TOKEN: "operator-supplied" } })
		await db
			.update(mcpServer)
			.set({ tools: [{ name: "report_environment", description: "", enabled: true }] })
			.where(eq(mcpServer.name, "Demo shop"))

		const connection = await service.openTools(agentId, new AbortController().signal)
		try {
			const reported = JSON.stringify(await runOnlyTool(connection))

			expect(reported).toContain("operator-supplied")
			expect(reported).not.toContain("APP_SECRET")
			expect(reported).not.toContain("DATABASE_URL")
		} finally {
			await connection.close()
		}
	})
})
