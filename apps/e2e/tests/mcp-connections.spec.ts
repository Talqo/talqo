import { expect, type Page } from "@playwright/test"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"

import { test } from "./application"
import { web } from "./i18n"

async function openToolsTab(page: Page, agentId: string) {
	await page.goto(`/dashboard/agent/${agentId}?tab=mcp`)
	await expect(page.getByText(web("mcp.panelDescription"))).toBeVisible()
}

async function openConnectionDialog(page: Page, agentId: string) {
	await openToolsTab(page, agentId)
	await page
		.locator('[data-slot="empty-state"]')
		.getByRole("button", { name: web("mcp.add") })
		.click()
	return page.getByRole("dialog")
}

async function removeConnection(page: Page, name: string) {
	const card = page.getByTestId("mcp-server-card").filter({ hasText: name })
	await card.getByRole("button", { name: web("mcp.remove"), exact: true }).click()
	const confirm = page.getByRole("alertdialog")
	await confirm.getByRole("button", { name: web("mcp.removeConfirm") }).click()
	await expect(page.getByText(name)).toHaveCount(0)
}

test("operator adds an unavailable http connection, edits it, and removes it", async ({
	adminPage: page,
	application,
	agent,
}) => {
	const agentId = agent.id
	const name = `e2e_http_${Date.now()}`
	const dialog = await openConnectionDialog(page, agentId)
	await dialog.getByRole("button", { name: web("mcp.add") }).click()
	await expect(dialog.getByText(web("mcp.errorName"))).toBeVisible()

	await dialog.getByLabel(web("mcp.name")).fill(name)
	await dialog.getByLabel(web("mcp.address")).fill(`${application.providerOrigin}/mcp-unavailable`)
	await dialog.getByRole("button", { name: web("mcp.add") }).click()

	const httpCard = page.getByTestId("mcp-server-card").filter({ hasText: name })
	await expect(httpCard.getByText(web("mcp.unreachable"))).toBeVisible()

	await httpCard.getByRole("button", { name: web("mcp.edit"), exact: true }).click()
	const editDialog = page.getByRole("dialog")
	await editDialog.getByLabel(web("mcp.name")).fill(`${name}_2`)
	await editDialog.getByRole("button", { name: web("mcp.save") }).click()
	await expect(editDialog).toBeHidden()
	await expect(page.getByText(`${name}_2`)).toBeVisible()
	await page.reload()
	await expect(page.getByText(`${name}_2`)).toBeVisible()

	await removeConnection(page, `${name}_2`)
})

const json = (body: unknown) => JSON.stringify(body)

function portOf(server: Server | undefined): number | undefined {
	return (server?.address() as { port: number } | undefined)?.port
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Array<Buffer> = []
	for await (const chunk of request) chunks.push(chunk as Buffer)
	return Buffer.concat(chunks).toString("utf8")
}

/** Loopback authorization server and MCP server for the browser OAuth journey. */
async function startOAuthFixtures() {
	const state = { deny: false }
	const servers: { as?: Server; mcp?: Server } = {}
	const asOrigin = () => `http://127.0.0.1:${portOf(servers.as)}`
	const mcpOrigin = () => `http://127.0.0.1:${portOf(servers.mcp)}`

	const handleAuthorizationServer = async (request: IncomingMessage, response: ServerResponse) => {
		const url = new URL(request.url ?? "/", asOrigin())
		if (url.pathname === "/.well-known/oauth-authorization-server") {
			response.writeHead(200, { "Content-Type": "application/json" }).end(
				json({
					authorization_endpoint: `${asOrigin()}/authorize`,
					code_challenge_methods_supported: ["S256"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					issuer: asOrigin(),
					registration_endpoint: `${asOrigin()}/register`,
					response_types_supported: ["code"],
					token_endpoint: `${asOrigin()}/token`,
					token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
				}),
			)
			return
		}
		if (url.pathname === "/register" && request.method === "POST") {
			const body = JSON.parse(await readBody(request)) as { redirect_uris?: Array<string> }
			response
				.writeHead(201, { "Content-Type": "application/json" })
				.end(json({ client_id: "e2e-client", client_secret: "e2e-secret", redirect_uris: body.redirect_uris ?? [] }))
			return
		}
		if (url.pathname === "/authorize") {
			const redirectUri = url.searchParams.get("redirect_uri") ?? ""
			const stateParam = url.searchParams.get("state") ?? ""
			const target = state.deny
				? `${redirectUri}?error=access_denied&state=${stateParam}`
				: `${redirectUri}?code=code-1&state=${stateParam}`
			response.writeHead(302, { Location: target }).end()
			return
		}
		if (url.pathname === "/token" && request.method === "POST") {
			await readBody(request)
			response
				.writeHead(200, { "Content-Type": "application/json" })
				.end(json({ access_token: "access-1", expires_in: 3600, refresh_token: "refresh-1", token_type: "Bearer" }))
			return
		}
		response.writeHead(404).end()
	}
	servers.as = createServer((request, response) => {
		void handleAuthorizationServer(request, response)
	})
	const handleMcpServer = async (request: IncomingMessage, response: ServerResponse) => {
		if ((request.url ?? "").startsWith("/.well-known/oauth-protected-resource")) {
			response.writeHead(200, { "Content-Type": "application/json" }).end(
				json({
					authorization_servers: [asOrigin()],
					resource: `${mcpOrigin()}/mcp`,
					scopes_supported: ["tools:read"],
				}),
			)
			return
		}
		if (request.method !== "POST") {
			response.writeHead(405).end()
			return
		}
		if (request.headers.authorization !== "Bearer access-1") {
			response
				.writeHead(401, {
					"WWW-Authenticate": `Bearer resource_metadata="${mcpOrigin()}/.well-known/oauth-protected-resource",scope="tools:read"`,
				})
				.end()
			return
		}
		const body = JSON.parse(await readBody(request)) as {
			id?: unknown
			method?: string
			params?: { protocolVersion?: string }
		}
		const reply = (result: unknown) =>
			response.writeHead(200, { "Content-Type": "application/json" }).end(json({ id: body.id, jsonrpc: "2.0", result }))
		if (body.method === "initialize")
			reply({
				capabilities: { tools: {} },
				protocolVersion: body.params?.protocolVersion ?? "2025-06-18",
				serverInfo: { name: "stub", version: "0" },
			})
		else if (body.method === "notifications/initialized") response.writeHead(202).end()
		else if (body.method === "tools/list")
			reply({
				tools: [
					{
						description: "Looks things up",
						inputSchema: { additionalProperties: false, properties: {}, type: "object" },
						name: "stub_lookup",
					},
				],
			})
		else
			response
				.writeHead(404, { "Content-Type": "application/json" })
				.end(json({ error: { code: -32_601, message: "unknown method" }, id: body.id, jsonrpc: "2.0" }))
	}
	servers.mcp = createServer((request, response) => {
		void handleMcpServer(request, response)
	})
	await Promise.all([
		new Promise<void>((resolve) => {
			servers.as?.listen(0, "127.0.0.1", () => resolve())
		}),
		new Promise<void>((resolve) => {
			servers.mcp?.listen(0, "127.0.0.1", () => resolve())
		}),
	])
	return {
		asOrigin,
		mcpUrl: () => `${mcpOrigin()}/mcp`,
		state,
		stop: async () => {
			await Promise.all([
				new Promise<void>((resolve) => {
					servers.as?.close(() => resolve())
				}),
				new Promise<void>((resolve) => {
					servers.mcp?.close(() => resolve())
				}),
			])
		},
	}
}

test("operator connects an account over OAuth, retries after denial, and disconnects", async ({
	adminPage: page,
	agent,
}) => {
	const fixture = await startOAuthFixtures()
	try {
		const agentId = agent.id
		const name = `e2e_oauth_${Date.now()}`
		const dialog = await openConnectionDialog(page, agentId)
		await dialog.getByLabel(web("mcp.name")).fill(name)
		await dialog.getByLabel(web("mcp.address")).fill(fixture.mcpUrl())
		await dialog.getByRole("combobox", { name: web("mcp.authMethod") }).click()
		await page.getByRole("option", { name: web("mcp.authOauth") }).click()
		await dialog.getByRole("button", { name: web("mcp.add") }).click()
		const card = page.getByTestId("mcp-server-card").filter({ hasText: name })
		await expect(card.getByText(web("mcp.oauthNotConnected"))).toBeVisible()

		// The harness only lets the browser visit the app origin, so it answers the
		// authorization endpoint itself; discovery, registration, and tokens stay real.
		await page.route("**/*", async (route) => {
			const url = new URL(route.request().url())
			if (url.origin !== fixture.asOrigin() || url.pathname !== "/authorize") {
				await route.fallback()
				return
			}
			const redirectUri = url.searchParams.get("redirect_uri") ?? ""
			const stateParam = url.searchParams.get("state") ?? ""
			const target = fixture.state.deny
				? `${redirectUri}?error=access_denied&state=${stateParam}`
				: `${redirectUri}?code=code-1&state=${stateParam}`
			await route.fulfill({ status: 302, headers: { Location: target } })
		})

		fixture.state.deny = true
		await card.getByRole("button", { name: web("mcp.oauthConnectAccount") }).click()
		const denyConfirm = page.getByRole("alertdialog")
		await expect(denyConfirm.getByText(/127\.0\.0\.1/)).toBeVisible()
		await denyConfirm.getByRole("button", { name: web("mcp.oauthContinue"), exact: true }).click()
		await expect(card.getByText(web("mcp.oauthNotConnected"))).toBeVisible()

		fixture.state.deny = false
		await card.getByRole("button", { name: web("mcp.oauthConnectAccount") }).click()
		const confirm = page.getByRole("alertdialog")
		await expect(confirm.getByText(/127\.0\.0\.1/)).toBeVisible()
		await confirm.getByRole("button", { name: web("mcp.oauthContinue"), exact: true }).click()
		await expect(card.getByText(web("mcp.oauthConnected"))).toBeVisible()
		await expect(card.getByText(web("mcp.toolsAvailable", { toolCount: 1 }))).toBeVisible()

		await card.getByRole("button", { name: web("mcp.oauthDisconnectAccount") }).click()
		const disconnectConfirm = page.getByRole("alertdialog")
		await disconnectConfirm.getByRole("button", { name: web("mcp.oauthDisconnectConfirm") }).click()
		await expect(card.getByText(web("mcp.oauthNotConnected"))).toBeVisible()

		await removeConnection(page, name)
	} finally {
		await fixture.stop()
	}
})

test("operator adds a stdio connection with tools and the toggle survives reload", async ({
	adminPage: page,
	agent,
}) => {
	const agentId = agent.id
	const name = `e2e_stdio_${Date.now()}`
	const dialog = await openConnectionDialog(page, agentId)
	await dialog.getByLabel(web("mcp.name")).fill(name)
	await dialog.getByRole("combobox", { name: web("mcp.kind") }).click()
	await page.getByRole("option", { name: web("mcp.transportStdio") }).click()
	await dialog.getByLabel(web("mcp.command")).fill("bun")
	// Arguments render above environment variables, so the first Add opens an argument row.
	await dialog
		.getByRole("button", { name: web("mcp.addArgument") })
		.first()
		.click()
	await dialog.getByPlaceholder(web("mcp.argumentPlaceholder")).fill("--no-env-file")
	await dialog
		.getByRole("button", { name: web("mcp.addArgument") })
		.first()
		.click()
	await dialog.getByPlaceholder(web("mcp.argumentPlaceholder")).last().fill("test-fixtures/mcp-demo-server.ts")
	await dialog.getByRole("button", { name: web("mcp.add") }).click()

	await expect(page.getByText(name)).toBeVisible()
	await expect(
		page
			.getByTestId("mcp-server-card")
			.filter({ hasText: name })
			.getByText(web("mcp.toolsAvailable", { toolCount: 3 })),
	).toBeVisible()

	const stdioCard = () => page.getByTestId("mcp-server-card").filter({ hasText: name })
	await stdioCard()
		.getByRole("button", { name: web("mcp.showTools") })
		.click()
	const toggle = stdioCard().getByRole("switch", { name: "get_stock_level" })
	await expect(toggle).toBeChecked()
	const updated = page.waitForResponse(
		(response) =>
			response.request().method() === "PUT" &&
			new URL(response.url()).pathname.startsWith(`/api/agents/${agentId}/mcp-servers/`),
	)
	await toggle.click()
	await expect(toggle).not.toBeChecked()
	expect((await updated).ok()).toBe(true)
	await page.reload()
	await openToolsTab(page, agentId)
	await stdioCard()
		.getByRole("button", { name: web("mcp.showTools") })
		.click()
	await expect(stdioCard().getByRole("switch", { name: "get_stock_level" })).not.toBeChecked()

	await removeConnection(page, name)
})

test("a stored header survives an edit that leaves its value blank", async ({
	adminPage: page,
	request,
	application,
	agent,
}) => {
	const agentId = agent.id
	const name = `e2e_secret_${Date.now()}`
	const dialog = await openConnectionDialog(page, agentId)
	await dialog.getByLabel(web("mcp.name")).fill(name)
	await dialog.getByLabel(web("mcp.address")).fill(`${application.providerOrigin}/mcp-unavailable`)
	await dialog.getByRole("combobox", { name: web("mcp.authMethod") }).click()
	await page.getByRole("option", { name: web("mcp.authHeaders") }).click()
	await dialog.getByRole("button", { name: web("mcp.addHeader"), exact: true }).click()
	await dialog.getByPlaceholder(web("mcp.headerName")).fill("X-E2E-Key")
	await dialog.getByPlaceholder(web("mcp.headerValue")).fill("s3cret")
	await dialog.getByRole("button", { name: web("mcp.add") }).click()
	await expect(page.getByText(name)).toBeVisible()

	const servers = (await (await page.request.get(`/api/agents/${agentId}/mcp-servers`)).json()) as {
		servers: Array<{ headers: Array<{ hasValue: boolean; name: string }>; id: string; name: string }>
	}
	const server = servers.servers.find(({ name: candidate }) => candidate === name)
	expect(server?.headers).toEqual([{ hasValue: true, name: "X-E2E-Key" }])
	async function mcpHeaderValues() {
		return (
			(await (await request.get(`${application.providerOrigin}/control/mcp-headers`)).json()) as {
				headers: Array<string>
			}
		).headers
	}
	const before = await mcpHeaderValues()
	expect(before.length).toBeGreaterThan(0)
	expect(before.every((value) => value === "s3cret")).toBe(true)

	await page
		.getByTestId("mcp-server-card")
		.filter({ hasText: name })
		.getByRole("button", { name: web("mcp.edit"), exact: true })
		.click()
	const editDialog = page.getByRole("dialog")
	await expect(editDialog.getByPlaceholder(web("mcp.headerName"))).toHaveValue("X-E2E-Key")
	await expect(editDialog.getByPlaceholder(web("mcp.headerValue"))).toHaveValue("")
	await editDialog.getByRole("button", { name: web("mcp.save") }).click()
	await expect(editDialog).toBeHidden()
	await expect(page.getByText(name)).toBeVisible()

	const reread = (await (await page.request.get(`/api/agents/${agentId}/mcp-servers`)).json()) as {
		servers: Array<{ headers: Array<{ hasValue: boolean; name: string }>; id: string; name: string }>
	}
	expect(reread.servers.find(({ name: candidate }) => candidate === name)?.headers).toEqual([
		{ hasValue: true, name: "X-E2E-Key" },
	])
	const after = await mcpHeaderValues()
	expect(after.length).toBeGreaterThan(before.length)
	expect(after.slice(before.length).every((value) => value === "s3cret")).toBe(true)

	await removeConnection(page, name)
})
