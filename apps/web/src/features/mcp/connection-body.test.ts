import type { McpServer } from "@/api/generated/models/mcpServer.zod"

import { describe, expect, test } from "bun:test"

import {
	type ConnectionDraft,
	connectionSummary,
	EMPTY_DRAFT,
	toCreateBody,
	toEditBody,
	toggledBody,
} from "./connection-body"

function server(overrides: Partial<McpServer> = {}): McpServer {
	return {
		id: "srv",
		name: "Stock",
		transport: "http",
		url: "https://example.test/mcp",
		authMode: "none",
		command: null,
		args: [],
		headers: [],
		env: [],
		tools: [],
		toolCount: 0,
		isWorking: true,
		isDisabled: false,
		oauthStatus: null,
		oauthClientId: null,
		oauthIssuer: null,
		hasOAuthClientSecret: false,
		revision: 4,
		...overrides,
	}
}

function draft(patch: Partial<ConnectionDraft> = {}): ConnectionDraft {
	return { ...EMPTY_DRAFT, name: "Stock", ...patch }
}

describe("toCreateBody", () => {
	test("refuses an incomplete or whitespace-only form instead of sending half of it", () => {
		expect(toCreateBody(EMPTY_DRAFT)).toEqual({ ok: false, reason: "nameRequired" })
		expect(toCreateBody(draft({ name: " \t " }))).toEqual({ ok: false, reason: "nameRequired" })
		expect(toCreateBody(draft({ url: " \t " }))).toEqual({ ok: false, reason: "addressRequired" })
		expect(toCreateBody(draft({ transport: "stdio", command: " \n " }))).toEqual({
			ok: false,
			reason: "commandRequired",
		})
		expect(
			toCreateBody(
				draft({
					url: "https://example.test/mcp",
					authMode: "headers",
					headers: [{ id: "h1", name: "X-API-Key", value: "" }],
				}),
			),
		).toEqual({ ok: false, reason: "secretRequired" })
	})

	test("refuses a name outside ASCII instead of mangling it into underscores", () => {
		expect(toCreateBody(draft({ name: "Obchodník", url: "https://example.test/mcp" }))).toEqual({
			ok: false,
			reason: "nameAscii",
		})
		expect(toCreateBody(draft({ name: "🔥 Shop", url: "https://example.test/mcp" }))).toEqual({
			ok: false,
			reason: "nameAscii",
		})
	})

	test("trims padded fields and accepts a name at the 80-character limit", () => {
		const name = "a".repeat(80)
		expect(toCreateBody(draft({ name: ` ${name} `, url: " https://example.test/mcp " }))).toEqual({
			ok: true,
			body: {
				name,
				server: { transport: "http", url: "https://example.test/mcp", authMode: "none" },
			},
		})
		expect(toCreateBody(draft({ name: `${name}x`, url: "https://example.test/mcp" }))).toEqual({
			ok: false,
			reason: "nameTooLong",
		})
	})
})

describe("connectionSummary", () => {
	test("uses the configured URL for HTTP connections", () => {
		expect(connectionSummary(server())).toBe("https://example.test/mcp")
	})

	test("shows the stdio command followed by its arguments", () => {
		expect(
			connectionSummary(
				server({ transport: "stdio", url: null, authMode: null, command: "bunx", args: ["-y", "@scope/server"] }),
			),
		).toBe("bunx -y @scope/server")
	})
})

describe("toggledBody", () => {
	test("never resends a secret the operator cannot see", () => {
		const body = toggledBody(
			server({ authMode: "headers", headers: [{ name: "X-API-Key", hasValue: true }] }),
			"get_stock",
			false,
		)

		// Sending the masked shape as a value would erase the stored secret.
		expect(body.server).toEqual({ transport: "http", url: "https://example.test/mcp", authMode: "headers" })
		expect(body.server).not.toHaveProperty("headers")
	})

	test("omits stdio environment variables for the same reason", () => {
		const body = toggledBody(
			server({ transport: "stdio", url: null, authMode: null, command: "npx", env: [{ name: "KEY", hasValue: true }] }),
			"get_stock",
			false,
		)

		expect(body.server).toEqual({ transport: "stdio", command: "npx", args: [] })
	})
})

function edit(
	patch: Partial<ConnectionDraft> = {},
	stored: { headers?: Array<{ name: string }>; env?: Array<{ name: string }> } = {},
) {
	return toEditBody(
		{ ...EMPTY_DRAFT, name: "Stock", url: "https://example.test/mcp", ...patch },
		{
			revision: 7,
			headers: [],
			env: [],
			...stored,
		},
	)
}

describe("oauth bodies", () => {
	test("sends entered application credentials on create", () => {
		expect(
			toCreateBody(
				draft({
					url: "https://example.test/mcp",
					authMode: "oauth",
					oauthClientId: " app ",
					oauthClientSecret: "secret",
					oauthIssuer: "https://auth.example.test",
				}),
			),
		).toMatchObject({
			ok: true,
			body: {
				server: {
					authMode: "oauth",
					oauthClientId: "app",
					oauthClientSecret: "secret",
					oauthIssuer: "https://auth.example.test",
				},
			},
		})
	})

	test("refuses a client secret without its client ID or issuer", () => {
		expect(
			toCreateBody(draft({ url: "https://example.test/mcp", authMode: "oauth", oauthClientSecret: "secret" })),
		).toEqual({
			ok: false,
			reason: "oauthSecretNeedsClient",
		})
		expect(
			toCreateBody(
				draft({
					url: "https://example.test/mcp",
					authMode: "oauth",
					oauthClientId: "app",
					oauthClientSecret: "secret",
				}),
			),
		).toEqual({
			ok: false,
			reason: "oauthSecretNeedsIssuer",
		})
	})

	test("keeps a stored secret when the edit leaves it blank and sends explicit clears", () => {
		const body = edit({ authMode: "oauth", oauthClientId: "", oauthIssuer: "" })
		expect(body).toMatchObject({
			ok: true,
			body: { server: { authMode: "oauth", oauthClientId: "", oauthIssuer: "" } },
		})
		const serverBody = (body as { body: { server: object } }).body.server
		expect(serverBody).not.toHaveProperty("oauthClientSecret")
	})
})

describe("toEditBody", () => {
	test("trims the name and keeps the revision without touching tools", () => {
		const body = edit({ name: " Stock " })

		expect(body).toMatchObject({ ok: true, body: { expectedRevision: 7, name: "Stock" } })
		// An explicit list replaces the enabled flags, so the dialog sends none and the stored ones survive.
		expect((body as { body: object }).body).not.toHaveProperty("tools")
	})

	test("leaves a stored secret alone when the operator leaves the value blank", () => {
		const body = edit(
			{ authMode: "headers", headers: [{ id: "h1", name: " X-API-Key ", value: "" }] },
			{ headers: [{ name: "X-API-Key" }] },
		)

		expect(body).toMatchObject({ ok: true, body: { server: { authMode: "headers" } } })
		// Sending the masked shape would replace the stored value with an empty one.
		expect((body as { body: { server: object } }).body.server).not.toHaveProperty("headers")
		expect((body as { body: { server: object } }).body.server).not.toHaveProperty("deleteHeaders")
	})

	test("sends a newly typed secret", () => {
		expect(edit({ authMode: "headers", headers: [{ id: "h1", name: "X-API-Key", value: "v" }] })).toMatchObject({
			ok: true,
			body: { server: { headers: { "X-API-Key": "v" } } },
		})
	})

	test("deletes a stored secret whose row the operator removed", () => {
		expect(edit({ authMode: "headers", headers: [] }, { headers: [{ name: "X-API-Key" }] })).toMatchObject({
			ok: true,
			body: { server: { deleteHeaders: ["X-API-Key"] } },
		})
	})

	test("forgets the old name when a header is replaced", () => {
		expect(
			edit(
				{ authMode: "headers", headers: [{ id: "h2", name: "X-New-Key", value: "v" }] },
				{ headers: [{ name: "X-API-Key" }] },
			),
		).toMatchObject({
			ok: true,
			body: { server: { headers: { "X-New-Key": "v" }, deleteHeaders: ["X-API-Key"] } },
		})
	})

	test("refuses a value with no name instead of silently dropping it", () => {
		expect(edit({ authMode: "headers", headers: [{ id: "h1", name: " ", value: "v" }] })).toEqual({
			ok: false,
			reason: "secretRequired",
		})
	})

	test("switches off header authentication without validating or sending hidden rows", () => {
		expect(
			edit(
				{
					authMode: "none",
					headers: [
						{ id: "h1", name: "X-API-Key", value: "secret" },
						{ id: "h2", name: "", value: "orphan" },
					],
				},
				{ headers: [{ name: "X-API-Key" }] },
			),
		).toEqual({
			ok: true,
			body: {
				name: "Stock",
				expectedRevision: 7,
				server: { transport: "http", url: "https://example.test/mcp", authMode: "none" },
			},
		})
	})
})

describe("env variables", () => {
	test("leaves a variable with no value out so the stored one survives", () => {
		const body = toEditBody(
			{
				...EMPTY_DRAFT,
				name: "Shop",
				transport: "stdio",
				command: "bunx",
				env: [{ id: "e1", name: "API_KEY", value: "" }],
			},
			{ revision: 1, headers: [], env: [{ name: "API_KEY" }] },
		)

		expect((body as { body: { server: object } }).body.server).not.toHaveProperty("env")
		expect((body as { body: { server: object } }).body.server).not.toHaveProperty("deleteEnv")
	})

	test("deletes a variable whose row the operator removed", () => {
		const body = toEditBody(
			{
				...EMPTY_DRAFT,
				name: "Shop",
				transport: "stdio",
				command: "bunx",
				env: [{ id: "e3", name: "REGION", value: "" }],
			},
			{ revision: 1, headers: [], env: [{ name: "API_KEY" }, { name: "REGION" }] },
		)

		expect(body).toMatchObject({ ok: true, body: { server: { deleteEnv: ["API_KEY"] } } })
	})

	test("sends an entered value without forgetting the untouched variables", () => {
		const body = toEditBody(
			{
				...EMPTY_DRAFT,
				name: "Shop",
				transport: "stdio",
				command: "bunx",
				env: [
					{ id: "e1", name: "API_KEY", value: "" },
					{ id: "e2", name: "REGION", value: "eu" },
				],
			},
			{ revision: 1, headers: [], env: [{ name: "API_KEY" }] },
		)

		expect(body).toMatchObject({ ok: true, body: { server: { env: { REGION: "eu" } } } })
		expect((body as { body: { server: object } }).body.server).not.toHaveProperty("deleteEnv")
	})

	test("builds an exact stdio create body and ignores an untouched empty row", () => {
		const body = toCreateBody(
			draft({
				transport: "stdio",
				command: "bunx",
				env: [
					{ id: "e1", name: "API_KEY", value: "one" },
					{ id: "e0", name: "", value: "" },
				],
			}),
		)

		expect(body).toEqual({
			ok: true,
			body: {
				name: "Stock",
				server: { transport: "stdio", command: "bunx", args: [], env: { API_KEY: "one" } },
			},
		})
	})

	test("refuses a half-filled variable instead of silently dropping it", () => {
		expect(
			toCreateBody(draft({ transport: "stdio", command: "bunx", env: [{ id: "e0", name: " ", value: "orphan" }] })),
		).toEqual({ ok: false, reason: "secretRequired" })
		expect(
			toCreateBody(draft({ transport: "stdio", command: "bunx", env: [{ id: "e1", name: "API_KEY", value: "" }] })),
		).toEqual({ ok: false, reason: "secretRequired" })
	})

	test("trims the command and arguments and collapses blanks and repeats", () => {
		const body = toCreateBody(
			draft({
				transport: "stdio",
				command: " bunx ",
				args: [
					{ id: "a1", value: "-y" },
					{ id: "a2", value: "" },
					{ id: "a3", value: "  -y  " },
					{ id: "a4", value: "@scope/server" },
				],
			}),
		)

		expect(body).toMatchObject({ ok: true, body: { server: { command: "bunx", args: ["-y", "@scope/server"] } } })
	})
})
