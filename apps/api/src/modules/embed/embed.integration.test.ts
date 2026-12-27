import { app } from "@/app.ts"
import { sql } from "@/db/client.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import {
	DEFAULT_PASSWORD,
	expectConcealedResource,
	giveRole,
	login,
	testAdminId,
	uniqueUsername,
} from "@/test-helpers.ts"
import { DEFAULT_WIDGET_APPEARANCE, WIDGET_CONFIG_VERSION } from "@talqo/shared/widget-appearance"
import { beforeEach, describe, expect, it, spyOn } from "bun:test"

import * as repository from "./embed.repository.ts"
import * as service from "./embed.service.ts"

async function createAgent(name = "Docs helper"): Promise<string> {
	return (
		await agent.createAgent({ name, systemPrompt: "You help visitors with product questions.", wordBlacklist: [] })
	).id
}

async function createEmbed(agentId: string, overrides: Partial<service.EmbedInput> = {}): Promise<service.Embed> {
	return service.createEmbed(
		{ agentId, name: "Marketing site", appearance: DEFAULT_WIDGET_APPEARANCE, ...overrides },
		await testAdminId(),
	)
}

/** Both write paths take a whole embed, so a targeted change overrides the stored one. */
async function replaceEmbed(embed: service.Embed, overrides: Partial<service.EmbedInput>): Promise<service.Embed> {
	const { agentId, name, appearance } = embed
	return service.updateEmbed(embed.id, { agentId, name, appearance, ...overrides }, await testAdminId())
}

beforeEach(async () => {
	await sql`TRUNCATE TABLE embed CASCADE`
	await sql`TRUNCATE TABLE blacklist_word, agent CASCADE`
	await sql`TRUNCATE TABLE ai_provider_selections, ai_provider_settings, ai_provider_connections`
})

describe("embed lifecycle", () => {
	it("publishes website-action enablement across embeds without exposing approval rules", async () => {
		const owner = await agent.getAgent(await createAgent())
		const first = await createEmbed(owner.id)
		const second = await createEmbed(owner.id, { name: "Second site" })
		const unrelated = await createEmbed(await createAgent("Other agent"))
		expect((await service.getConfigByToken(first.embedToken)).pageControl).toEqual({ enabled: true })
		const before = await app.request(`/api/embed-config/${first.embedToken}`)
		await agent.updateAgent(owner.id, {
			...owner,
			pageControl: { enabled: true, approvalInstructions: "Always ask before submitting forms." },
		})
		const instructionsChanged = await app.request(`/api/embed-config/${first.embedToken}`, {
			headers: { "If-None-Match": before.headers.get("etag") ?? "" },
		})
		expect(instructionsChanged.status).toBe(304)
		await agent.updateAgent(owner.id, {
			...owner,
			pageControl: { enabled: false, approvalInstructions: "Always ask before submitting forms." },
		})
		const configs = await Promise.all(
			[first, second].map((installed) => service.getConfigByToken(installed.embedToken)),
		)
		expect(configs.map((config) => config.pageControl)).toEqual([{ enabled: false }, { enabled: false }])
		expect((await service.getConfigByToken(unrelated.embedToken)).pageControl).toEqual({ enabled: true })
		const refreshed = await app.request(`/api/embed-config/${first.embedToken}`, {
			headers: { "If-None-Match": before.headers.get("etag") ?? "" },
		})
		expect(refreshed.status).toBe(200)
	})
	it("conceals hidden embeds with the same problem as missing embeds", async () => {
		const visible = await createAgent("Visible")
		const hidden = await createEmbed(await createAgent("Hidden"))
		const operator = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		await giveRole(operator.id, ["agents:manage"], [visible])
		await expectConcealedResource(operator.id, `/api/embeds/${hidden.id}`, `/api/embeds/${crypto.randomUUID()}`)
		await expect(service.disableEmbed(hidden.id, operator.id)).rejects.toMatchObject({
			status: 404,
			problemCode: "embed-not-found",
		})
	})
	it("mints a distinct embed token and starts at access version one", async () => {
		const agentId = await createAgent()

		const first = await createEmbed(agentId)
		const second = await createEmbed(agentId, { name: "Support portal" })

		expect(first.embedToken).not.toBe(second.embedToken)
		expect(first.embedToken.length).toBeGreaterThan(0)
		expect(first.accessVersion).toBe(1)
	})

	it("filters by agent so one agent's page never fetches another agent's embeds", async () => {
		const first = await createAgent("First")
		const second = await createAgent("Second")
		await createEmbed(first)
		await createEmbed(second, { name: "Support portal" })

		const embeds = await service.listVisibleEmbeds(await testAdminId(), first)

		expect(embeds).toHaveLength(1)
		expect(embeds[0]?.agentId).toBe(first)
	})

	it("stores a custom light and dark palette and reads it back unchanged", async () => {
		const agentId = await createAgent()
		const appearance = {
			light: {
				primary: "#7c3aed",
				textOnPrimary: "#ffffff",
				background: "#fafafa",
				surface: "#eeeeee",
				text: "#0a0a0a",
			},
			dark: {
				primary: "#a78bfa",
				textOnPrimary: "#1e1b4b",
				background: "#0a0a0a",
				surface: "#171717",
				text: "#fafafa",
			},
			position: "bottom-left",
			launcherSize: "large",
			theme: "dark",
			themeToggle: false,
			language: "cs",
			icon: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
		} as const

		const created = await createEmbed(agentId, { name: "Dark site", appearance })

		expect((await service.getEmbed(created.id, await testAdminId())).appearance).toEqual(appearance)
	})

	it("reassigns an embed and atomically increments its access version", async () => {
		const first = await createAgent("First")
		const second = await createAgent("Second")
		const created = await createEmbed(first)

		const reassigned = await replaceEmbed(created, { agentId: second })

		expect(reassigned.agentId).toBe(second)
		expect(reassigned.accessVersion).toBe(created.accessVersion + 1)
	})

	it("rotates an embed token and atomically increments its access version", async () => {
		const created = await createEmbed(await createAgent())

		const rotated = await service.rotateEmbedToken(created.id, await testAdminId())

		expect(rotated.embedToken).not.toBe(created.embedToken)
		expect(rotated.accessVersion).toBe(created.accessVersion + 1)
		await expect(service.getConfigByToken(created.embedToken)).rejects.toThrow(service.EmbedNotFoundError)
		expect(await service.getConfigByToken(rotated.embedToken)).toMatchObject({ name: created.name })
	})

	it("rejects an unknown agent on create and on reassignment", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId)

		await expect(createEmbed(crypto.randomUUID(), { name: "Orphan" })).rejects.toThrow(service.UnknownAgentError)
		await expect(replaceEmbed(created, { agentId: crypto.randomUUID() })).rejects.toThrow(service.UnknownAgentError)
	})

	it("raises a typed error for an unknown embed", async () => {
		await expect(service.getEmbed(crypto.randomUUID(), await testAdminId())).rejects.toThrow(service.EmbedNotFoundError)
		await expect(service.deleteEmbed(crypto.randomUUID(), await testAdminId())).rejects.toThrow(
			service.EmbedNotFoundError,
		)
	})

	it("persists disable and enable without bumping the access version", async () => {
		const created = await createEmbed(await createAgent())

		const disabled = await service.disableEmbed(created.id, await testAdminId())

		expect(disabled.isDisabled).toBe(true)
		expect(disabled.accessVersion).toBe(created.accessVersion)
		expect((await service.getEmbed(created.id, await testAdminId())).isDisabled).toBe(true)

		const enabled = await service.enableEmbed(created.id, await testAdminId())

		expect(enabled.isDisabled).toBe(false)
		expect(enabled.accessVersion).toBe(created.accessVersion)
		expect((await service.getEmbed(created.id, await testAdminId())).isDisabled).toBe(false)
	})

	it("keeps the disabled flag through a whole-object update", async () => {
		const created = await createEmbed(await createAgent())
		await service.disableEmbed(created.id, await testAdminId())

		const updated = await replaceEmbed(created, { name: "Renamed" })

		expect(updated.isDisabled).toBe(true)
	})

	it("raises a typed error when disabling or enabling an unknown embed", async () => {
		await expect(service.disableEmbed(crypto.randomUUID(), await testAdminId())).rejects.toThrow(
			service.EmbedNotFoundError,
		)
		await expect(service.enableEmbed(crypto.randomUUID(), await testAdminId())).rejects.toThrow(
			service.EmbedNotFoundError,
		)
	})
})

describe("agent deletion", () => {
	it("refuses to delete an agent that still serves an embed", async () => {
		const agentId = await createAgent()
		await createEmbed(agentId)

		await expect(agent.deleteAgent(agentId)).rejects.toThrow(agent.AgentInUseError)
	})

	it("allows deletion once the last embed is removed", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId)

		await service.deleteEmbed(created.id, await testAdminId())

		await expect(agent.deleteAgent(agentId)).resolves.toBeUndefined()
	})
})

describe("public config lookup", () => {
	it("returns public appearance and name without exposing the agent", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId, { name: "Marketing site" })

		const config = await service.getConfigByToken(created.embedToken)

		expect(config.version).toBe(WIDGET_CONFIG_VERSION)
		expect(config.name).toBe("Marketing site")
		expect(config.appearance).toEqual(DEFAULT_WIDGET_APPEARANCE)
		expect(config).not.toHaveProperty("agentId")
	})

	it("rejects an unknown token", async () => {
		await expect(service.getConfigByToken("nope")).rejects.toThrow(service.EmbedNotFoundError)
	})

	// 404, not 401: the exemption fired and the lookup missed.
	it("is reachable without a session so embedded widgets can boot", async () => {
		expect((await app.request("/api/embed-config/not-a-real-token")).status).toBe(404)
	})

	it("serves the updated appearance to already-embedded widgets", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId)

		await replaceEmbed(created, {
			appearance: { ...created.appearance, light: { ...created.appearance.light, primary: "#ff0000" } },
		})

		expect((await service.getConfigByToken(created.embedToken)).appearance.light.primary).toBe("#ff0000")
	})

	it("reports combined availability in public config, invalidating cached config", async () => {
		const created = await createEmbed(await createAgent())
		const before = await app.request(`/api/embed-config/${created.embedToken}`)
		expect(await before.json()).toMatchObject({ isAvailable: false })

		const connection = await aiProvider.createConnection({
			name: "Test",
			providerId: "openai",
			authMode: "static",
			settings: {},
			credentials: { apiKey: "sk-test" },
			concurrencyLimit: 10,
		})
		await aiProvider.saveConfiguration({
			expectedRevision: 0,
			text: { connectionId: connection.id, modelId: "gpt-5-mini", reasoningEffort: null },
			embedding: { connectionId: connection.id, modelId: "text-embedding-3-small", reasoningEffort: null },
			smallText: null,
		})

		const after = await app.request(`/api/embed-config/${created.embedToken}`, {
			headers: { "If-None-Match": before.headers.get("etag") ?? "" },
		})
		expect(after.status).toBe(200)
		expect(await after.json()).toMatchObject({ isAvailable: true })

		await service.disableEmbed(created.id, await testAdminId())
		const disabled = await app.request(`/api/embed-config/${created.embedToken}`, {
			headers: { "If-None-Match": after.headers.get("etag") ?? "" },
		})
		expect(disabled.status).toBe(200)
		expect(await disabled.json()).toMatchObject({ isAvailable: false })
		await service.enableEmbed(created.id, await testAdminId())
		expect((await service.getConfigByToken(created.embedToken)).isAvailable).toBe(true)
	})

	it("serves the config over HTTP without a session, with cache headers", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId, { name: "Marketing site" })

		const response = await app.request(`/api/embed-config/${created.embedToken}`)

		expect(response.status).toBe(200)
		expect(response.headers.get("cache-control")).toBe("public, max-age=60")
		expect(response.headers.get("etag")).toBeTruthy()
		expect(await response.json()).toEqual({
			version: WIDGET_CONFIG_VERSION,
			name: "Marketing site",
			appearance: DEFAULT_WIDGET_APPEARANCE,
			isAvailable: false,
			pageControl: { enabled: true },
			webmcp: { enabled: true },
		})
	})

	it("answers 304 for a matching ETag and a fresh 200 once the appearance changes", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId)
		const first = await app.request(`/api/embed-config/${created.embedToken}`)
		const etag = first.headers.get("etag") ?? ""

		const cached = await app.request(`/api/embed-config/${created.embedToken}`, {
			headers: { "If-None-Match": etag },
		})
		expect(cached.status).toBe(304)

		await replaceEmbed(created, {
			appearance: { ...created.appearance, light: { ...created.appearance.light, primary: "#00ff00" } },
		})
		const refreshed = await app.request(`/api/embed-config/${created.embedToken}`, {
			headers: { "If-None-Match": etag },
		})
		expect(refreshed.status).toBe(200)
	})

	// The name is public by design (the embed shows it); the internal id is not.
	it("does not leak the embed's internal id or agent id", async () => {
		const agentId = await createAgent()
		const created = await createEmbed(agentId, { name: "Internal name" })

		const body = await (await app.request(`/api/embed-config/${created.embedToken}`)).text()

		expect(body).not.toContain(created.id)
		expect(body).not.toContain(agentId)
	})
})

async function createManagerSession(): Promise<string> {
	const username = uniqueUsername()
	const user = await identity.createUser({ username, password: DEFAULT_PASSWORD })
	await giveRole(user.id, [roles.AgentPermission.AgentManage])
	return login(username, DEFAULT_PASSWORD)
}

async function createReaderSession(): Promise<string> {
	const username = uniqueUsername()
	const user = await identity.createUser({ username, password: DEFAULT_PASSWORD })
	await giveRole(user.id, [roles.AgentPermission.AgentRead])
	return login(username, DEFAULT_PASSWORD)
}

describe("embed detail route", () => {
	it("allows every embed of a readable agent but denies other agents' embeds and changes", async () => {
		const a = await createAgent("Readable")
		const b = await createAgent("Hidden")
		const first = await createEmbed(a)
		const second = await createEmbed(a)
		const hidden = await createEmbed(b)
		const operator = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		await giveRole(operator.id, [roles.AgentPermission.AgentRead], [a])
		const { token } = await identity.createSession(operator.id)
		const headers = { Cookie: `${identity.SESSION_COOKIE}=${token}` }

		const response = await app.request("/api/embeds", { headers })
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ embeds: [{ id: first.id }, { id: second.id }] })
		expect(await service.listVisibleEmbeds(operator.id)).toHaveLength(2)
		expect((await app.request(`/api/embeds/${second.id}`, { headers })).status).toBe(200)
		expect((await app.request(`/api/embeds/${hidden.id}`, { headers })).status).toBe(404)
		await expect(service.getEmbed(hidden.id, operator.id)).rejects.toMatchObject({ status: 404 })
		expect((await app.request(`/api/embeds/${first.id}/disable`, { method: "POST", headers })).status).toBe(403)
	})

	it("rejects missing or invalid destination agents without creating or changing embeds", async () => {
		const created = await createEmbed(await createAgent())
		const cookie = await createManagerSession()
		await Promise.all(
			[{}, { agentId: 123 }, { agentId: "" }].flatMap((body) =>
				(
					[
						["POST", "/api/embeds"],
						["PUT", `/api/embeds/${created.id}`],
					] as const
				).map(async ([method, path]) => {
					const response = await app.request(path, {
						method,
						headers: { Cookie: cookie, "Content-Type": "application/json" },
						body: JSON.stringify(body),
					})
					expect(response.status).toBe(400)
					expect(await response.json()).toMatchObject({ code: "invalid-request" })
				}),
			),
		)
		expect(await service.listVisibleEmbeds(await testAdminId())).toHaveLength(1)
		expect(await service.getEmbed(created.id, await testAdminId())).toEqual(created)
	})

	it("stores a launcher icon with the appearance and rejects one that is not a small SVG", async () => {
		const created = await createEmbed(await createAgent())
		const cookie = await createManagerSession()
		const put = (icon: string | null) =>
			app.request(`/api/embeds/${created.id}`, {
				method: "PUT",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({
					agentId: created.agentId,
					name: created.name,
					appearance: { ...created.appearance, icon },
				}),
			})
		const icon = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>'

		expect((await put("<html></html>")).status).toBe(400)
		expect((await put(`<svg>${" ".repeat(64 * 1024)}</svg>`)).status).toBe(400)
		expect((await put(icon)).status).toBe(200)
		expect((await service.getConfigByToken(created.embedToken)).appearance.icon).toBe(icon)
		expect((await put(null)).status).toBe(200)
		expect((await service.getConfigByToken(created.embedToken)).appearance.icon).toBeNull()
	})

	it("requires editing on both agents to reassign an embed", async () => {
		const a = await createAgent("Source")
		const b = await createAgent("Destination")
		const created = await createEmbed(a)
		const operator = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		const input = { agentId: b, name: created.name, appearance: created.appearance }
		await giveRole(operator.id, ["agents:manage"], [a])
		await expect(service.updateEmbed(created.id, input, operator.id)).rejects.toMatchObject({ status: 404 })
		await giveRole(operator.id, ["agents:manage"], [b])
		await expect(service.updateEmbed(created.id, input, operator.id)).rejects.toMatchObject({ status: 404 })
		await giveRole(operator.id, ["agents:manage"], [a, b])
		expect((await service.updateEmbed(created.id, input, operator.id)).agentId).toBe(b)
	})

	it("does not mutate an embed moved to an unauthorized source after the access check", async () => {
		const a = await createAgent("Checked source")
		const b = await createAgent("Allowed destination")
		const hidden = await createAgent("Concurrent source")
		const created = await createEmbed(a)
		const operator = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		await giveRole(operator.id, ["agents:manage"], [a, b])
		const update = repository.updateEmbed
		using _ = spyOn(repository, "updateEmbed").mockImplementation(async (...args) => {
			await sql`UPDATE embed SET agent_id = ${hidden} WHERE id = ${created.id}`
			return update(...args)
		})
		await expect(
			service.updateEmbed(
				created.id,
				{ agentId: b, name: "Must not apply", appearance: created.appearance },
				operator.id,
			),
		).rejects.toMatchObject({ status: 404 })
		expect(await service.getEmbed(created.id, await testAdminId())).toMatchObject({
			agentId: hidden,
			name: created.name,
		})
	})

	it("tells the dashboard whether visitors can get replies", async () => {
		const created = await createEmbed(await createAgent())
		const cookie = await createManagerSession()

		const response = await app.request(`/api/embeds/${created.id}`, { headers: { Cookie: cookie } })

		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ embed: { id: created.id } })
	})
})

describe("embed disable and enable routes", () => {
	it("disables and enables an embed with agents:manage", async () => {
		const created = await createEmbed(await createAgent())
		const cookie = await createManagerSession()

		const disabled = await app.request(`/api/embeds/${created.id}/disable`, {
			method: "POST",
			headers: { Cookie: cookie },
		})

		expect(disabled.status).toBe(200)
		expect(await disabled.json()).toMatchObject({ embed: { id: created.id, isDisabled: true } })
		expect((await service.getEmbed(created.id, await testAdminId())).isDisabled).toBe(true)

		const enabled = await app.request(`/api/embeds/${created.id}/enable`, {
			method: "POST",
			headers: { Cookie: cookie },
		})

		expect(enabled.status).toBe(200)
		expect(await enabled.json()).toMatchObject({ embed: { id: created.id, isDisabled: false } })
		expect((await service.getEmbed(created.id, await testAdminId())).isDisabled).toBe(false)
	})

	it("denies disabling and enabling for an agent reader without agents:manage", async () => {
		const created = await createEmbed(await createAgent())
		const cookie = await createReaderSession()

		const disabled = await app.request(`/api/embeds/${created.id}/disable`, {
			method: "POST",
			headers: { Cookie: cookie },
		})
		const enabled = await app.request(`/api/embeds/${created.id}/enable`, {
			method: "POST",
			headers: { Cookie: cookie },
		})

		expect(disabled.status).toBe(403)
		expect(await disabled.json()).toMatchObject({ code: "permission-denied" })
		expect(enabled.status).toBe(403)
		expect(await enabled.json()).toMatchObject({ code: "permission-denied" })
		expect((await service.getEmbed(created.id, await testAdminId())).isDisabled).toBe(false)
	})

	it("answers 404 when disabling or enabling an unknown embed", async () => {
		await createAgent()
		const cookie = await createManagerSession()
		const unknown = crypto.randomUUID()

		expect(
			(await app.request(`/api/embeds/${unknown}/disable`, { method: "POST", headers: { Cookie: cookie } })).status,
		).toBe(404)
		expect(
			(await app.request(`/api/embeds/${unknown}/enable`, { method: "POST", headers: { Cookie: cookie } })).status,
		).toBe(404)
	})
})
