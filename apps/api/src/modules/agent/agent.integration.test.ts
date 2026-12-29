import { app } from "@/app.ts"
import { sql } from "@/db/client.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import { createAdminSession, DEFAULT_PASSWORD, giveRole, login, testAdminId, uniqueUsername } from "@/test-helpers.ts"
import { beforeEach, describe, expect, it } from "bun:test"

import * as service from "./agent.service.ts"

type AgentPayload = {
	agent: {
		createdAt: string
		id: string
		name: string
		systemPrompt: string
		updatedAt: string
		wordBlacklist: Array<string>
	}
}

async function createMemberSession(
	grantedBy: string,
	permissions: Array<roles.GrantablePermission | roles.AgentPermission> = [],
): Promise<string> {
	const username = uniqueUsername()
	const member = await identity.createUser({ username, password: DEFAULT_PASSWORD })
	await giveRole(member.id, permissions)
	return login(username)
}

function createJsonRequest(cookie: string, method: string, path: string, body?: unknown): Response | Promise<Response> {
	return app.request(path, {
		method,
		headers: { Cookie: cookie, "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	})
}

beforeEach(async () => {
	// CASCADE because `embed` references `agent`.
	await sql`TRUNCATE TABLE blacklist_word, agent, permission_grant, invitation, session, "user" CASCADE`
})

describe("agent CRUD", () => {
	it("stores approval instructions and preserves them when other settings are saved", async () => {
		const created = await service.createAgent({ name: "Website helper", systemPrompt: "Help.", wordBlacklist: [] })
		expect(created.pageControl.enabled).toBe(true)
		expect(created.pageControl.approvalInstructions).toContain("Ask before purchases")
		expect(created.pageControl.defaultApprovalInstructions).toBe(created.pageControl.approvalInstructions)
		const saved = await service.updateAgent(created.id, {
			...created,
			pageControl: { enabled: false, approvalInstructions: "  Ask before submitting any form.  " },
		})
		expect(saved.pageControl).toEqual({
			enabled: false,
			approvalInstructions: "Ask before submitting any form.",
			defaultApprovalInstructions: created.pageControl.approvalInstructions,
		})
		const renamed = await service.updateAgent(created.id, {
			name: "Renamed",
			systemPrompt: "Help more.",
			wordBlacklist: [],
		})
		expect(renamed.pageControl).toEqual(saved.pageControl)
		await expect(
			service.updateAgent(created.id, {
				...renamed,
				pageControl: { enabled: true, approvalInstructions: "   " },
			}),
		).rejects.toBeInstanceOf(service.InvalidAgentInputError)
	})
	it("creates, reads, updates, and hard-deletes an aggregate", async () => {
		const { cookie } = await createAdminSession()

		const created = await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Support",
			systemPrompt: "Help users.",
			wordBlacklist: ["Spam", "SPAM", "abuse"],
		})
		expect(created.status).toBe(201)
		const { agent } = (await created.json()) as AgentPayload
		expect(agent.name).toBe("Support")
		expect(agent.wordBlacklist).toEqual(["Spam", "abuse"])
		expect(agent).not.toHaveProperty("embedToken")

		const fetched = await app.request(`/api/agents/${agent.id}`, { headers: { Cookie: cookie } })
		expect(fetched.status).toBe(200)
		const fetchedBody = (await fetched.json()) as AgentPayload
		expect(fetchedBody.agent.id).toBe(agent.id)
		expect(fetchedBody.agent.wordBlacklist).toEqual(["Spam", "abuse"])

		const updated = await createJsonRequest(cookie, "PUT", `/api/agents/${agent.id}`, {
			name: "Support 2",
			systemPrompt: "Help more.",
			wordBlacklist: ["abuse"],
		})
		expect(updated.status).toBe(200)
		expect(((await updated.json()) as AgentPayload).agent.systemPrompt).toBe("Help more.")

		const listed = await app.request("/api/agents", { headers: { Cookie: cookie } })
		const { agents } = (await listed.json()) as { agents: Array<{ name: string }> }
		expect(agents.map((row) => row.name)).toEqual(["Support 2"])

		const deleted = await app.request(`/api/agents/${agent.id}`, {
			method: "DELETE",
			headers: { Cookie: cookie },
		})
		expect(deleted.status).toBe(204)

		const refetch = await app.request(`/api/agents/${agent.id}`, { headers: { Cookie: cookie } })
		expect(refetch.status).toBe(404)
	})

	it("cascades blacklist rows on delete", async () => {
		const { cookie } = await createAdminSession()
		const created = await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Cascade",
			systemPrompt: "Prompt",
			wordBlacklist: ["one", "two"],
		})
		const { agent } = (await created.json()) as AgentPayload

		const before = await sql<
			Array<{ count: number }>
		>`SELECT count(*)::int AS count FROM blacklist_word WHERE agent_id = ${agent.id}`
		expect(before[0]?.count).toBe(2)

		await app.request(`/api/agents/${agent.id}`, { method: "DELETE", headers: { Cookie: cookie } })

		const after = await sql<
			Array<{ count: number }>
		>`SELECT count(*)::int AS count FROM blacklist_word WHERE agent_id = ${agent.id}`
		expect(after[0]?.count).toBe(0)
	})

	it("orders the list case-insensitively by name", async () => {
		const { cookie } = await createAdminSession()
		await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "zebra",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Apple",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})

		const response = await app.request("/api/agents", { headers: { Cookie: cookie } })
		const { agents } = (await response.json()) as { agents: Array<{ name: string }> }
		expect(agents.map((row) => row.name)).toEqual(["Apple", "zebra"])
	})

	it("rejects duplicate agent names case-insensitively on create and persists nothing", async () => {
		const { cookie } = await createAdminSession()
		await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Support",
			systemPrompt: "Prompt",
			wordBlacklist: ["spam"],
		})

		const duplicate = await createJsonRequest(cookie, "POST", "/api/agents", {
			name: " support ",
			systemPrompt: "Prompt",
			wordBlacklist: ["word-that-must-not-persist"],
		})
		expect(duplicate.status).toBe(409)

		const agentCount = await sql<Array<{ count: number }>>`SELECT count(*)::int AS count FROM agent`
		expect(agentCount[0]?.count).toBe(1)
		const wordCount = await sql<Array<{ count: number }>>`SELECT count(*)::int AS count FROM blacklist_word`
		expect(wordCount[0]?.count).toBe(1)

		const listed = await app.request("/api/agents", { headers: { Cookie: cookie } })
		const { agents: listedAgents } = (await listed.json()) as { agents: Array<{ name: string }> }
		expect(listedAgents.map((row) => row.name)).toEqual(["Support"])
	})

	it("rejects duplicate names case-insensitively on update", async () => {
		const { cookie } = await createAdminSession()
		await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Alpha",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		const second = await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "Beta",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		const { agent } = (await second.json()) as AgentPayload

		const conflict = await createJsonRequest(cookie, "PUT", `/api/agents/${agent.id}`, {
			name: " ALPHA",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(conflict.status).toBe(409)
	})

	it("returns 404 when updating or deleting an unknown agent", async () => {
		const { cookie } = await createAdminSession()
		const unknown = crypto.randomUUID()

		const updated = await createJsonRequest(cookie, "PUT", `/api/agents/${unknown}`, {
			name: "Ghost",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(updated.status).toBe(404)

		const deleted = await app.request(`/api/agents/${unknown}`, { method: "DELETE", headers: { Cookie: cookie } })
		expect(deleted.status).toBe(404)
	})

	it("rejects invalid aggregate payloads with 400", async () => {
		const { cookie } = await createAdminSession()

		const emptyName = await createJsonRequest(cookie, "POST", "/api/agents", {
			name: "",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(emptyName.status).toBe(400)
	})
})

describe("agent service interface", () => {
	it("exposes normalized aggregates to in-process consumers", async () => {
		const created = await service.createAgent({
			name: "  Direct Consumer  ",
			systemPrompt: "  Serve via service.  ",
			wordBlacklist: ["Spam", "spam "],
		})

		expect(created.name).toBe("Direct Consumer")
		expect(created.wordBlacklist).toEqual(["Spam"])

		const fetched = await service.getAgent(created.id)
		expect(fetched).toEqual(created)

		const listed = await service.listAgents(await testAdminId())
		expect(listed.map((agent) => agent.id)).toEqual([created.id])

		await service.deleteAgent(created.id)
		await expect(service.getAgent(created.id)).rejects.toBeInstanceOf(service.AgentNotFoundError)
	})
})

describe("agent authorization", () => {
	it("lets a read-only operator list and inspect but not mutate", async () => {
		const admin = await createAdminSession()
		const created = await createJsonRequest(admin.cookie, "POST", "/api/agents", {
			name: "ReadOnly Target",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		const { agent } = (await created.json()) as AgentPayload

		const reader = await createMemberSession(admin.userId, ["agents:read"])
		expect((await app.request("/api/agents", { headers: { Cookie: reader } })).status).toBe(200)
		expect((await app.request(`/api/agents/${agent.id}`, { headers: { Cookie: reader } })).status).toBe(200)

		const attemptCreate = await createJsonRequest(reader, "POST", "/api/agents", {
			name: "Nope",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(attemptCreate.status).toBe(403)

		const attemptUpdate = await createJsonRequest(reader, "PUT", `/api/agents/${agent.id}`, {
			name: "Nope",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(attemptUpdate.status).toBe(403)

		expect(
			(await app.request(`/api/agents/${agent.id}`, { method: "DELETE", headers: { Cookie: reader } })).status,
		).toBe(403)
	})

	it("lets a manage-only operator read, because manage implies read", async () => {
		const admin = await createAdminSession()
		const created = await createJsonRequest(admin.cookie, "POST", "/api/agents", {
			name: "Managed",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(created.status).toBe(201)
		const { agent } = (await created.json()) as AgentPayload
		const manager = await createMemberSession(admin.userId, ["agents:manage"])
		expect(
			(
				await createJsonRequest(manager, "POST", "/api/agents", {
					name: "Forbidden",
					systemPrompt: "No",
					wordBlacklist: [],
				})
			).status,
		).toBe(403)
		expect((await app.request(`/api/agents/${agent.id}`, { headers: { Cookie: manager } })).status).toBe(200)
		expect((await app.request("/api/agents", { headers: { Cookie: manager } })).status).toBe(200)
		expect(
			(await app.request(`/api/agents/${agent.id}`, { method: "DELETE", headers: { Cookie: manager } })).status,
		).toBe(403)
		const deleter = await createMemberSession(admin.userId, ["agents:delete"])
		expect((await app.request(`/api/agents/${agent.id}`, { headers: { Cookie: deleter } })).status).toBe(200)
		expect(
			(
				await createJsonRequest(deleter, "PUT", `/api/agents/${agent.id}`, {
					name: "Forbidden edit",
					systemPrompt: "No",
					wordBlacklist: [],
				})
			).status,
		).toBe(403)
		expect(
			(await app.request(`/api/agents/${agent.id}`, { method: "DELETE", headers: { Cookie: deleter } })).status,
		).toBe(204)
	})

	it("gives agent managers full access to every existing and new agent", async () => {
		const admin = await createAdminSession()
		const existing = await createJsonRequest(admin.cookie, "POST", "/api/agents", {
			name: "Existing private agent",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(existing.status).toBe(201)
		const { agent: existingAgent } = (await existing.json()) as AgentPayload

		const managerUsername = uniqueUsername()
		const manager = await identity.createUser({ username: managerUsername, password: DEFAULT_PASSWORD })
		await giveRole(manager.id, ["agents:manage_all"])
		const managerCookie = await login(managerUsername)
		const fullAccess = [...roles.AGENT_PERMISSIONS]

		const before = await app.request("/api/agents", { headers: { Cookie: managerCookie } })
		const beforeBody = (await before.json()) as { agents: Array<{ name: string; permissions: Array<string> }> }
		expect(beforeBody.agents.map(({ name, permissions }) => ({ name, permissions }))).toEqual([
			{ name: "Existing private agent", permissions: fullAccess },
		])
		expect((await app.request(`/api/agents/${existingAgent.id}`, { headers: { Cookie: managerCookie } })).status).toBe(
			200,
		)
		expect(
			(
				await createJsonRequest(managerCookie, "PUT", `/api/agents/${existingAgent.id}`, {
					name: "Existing managed",
					systemPrompt: "Updated existing prompt",
					wordBlacklist: [],
				})
			).status,
		).toBe(200)

		const created = await createJsonRequest(managerCookie, "POST", "/api/agents", {
			name: "Manager created",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})
		expect(created.status).toBe(201)
		const { agent } = (await created.json()) as AgentPayload
		expect(
			(
				await createJsonRequest(managerCookie, "PUT", `/api/agents/${agent.id}`, {
					name: "Manager updated",
					systemPrompt: "Updated prompt",
					wordBlacklist: [],
				})
			).status,
		).toBe(200)

		await service.createAgent({
			name: "Admin created after grant",
			systemPrompt: "Prompt",
			wordBlacklist: [],
		})

		const listed = await app.request("/api/agents", { headers: { Cookie: managerCookie } })
		const body = (await listed.json()) as { agents: Array<{ name: string; permissions: Array<string> }> }
		expect(body.agents.map(({ name, permissions }) => ({ name, permissions }))).toEqual([
			{ name: "Admin created after grant", permissions: fullAccess },
			{ name: "Existing managed", permissions: fullAccess },
			{ name: "Manager updated", permissions: fullAccess },
		])
		expect(
			(await app.request(`/api/agents/${agent.id}`, { method: "DELETE", headers: { Cookie: managerCookie } })).status,
		).toBe(204)
	})

	it("returns an empty discovery list and denies creation without agent grants", async () => {
		const admin = await createAdminSession()
		const member = await createMemberSession(admin.userId)
		const response = await app.request("/api/agents", { headers: { Cookie: member } })
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ agents: [] })
		expect(
			(
				await createJsonRequest(member, "POST", "/api/agents", {
					name: "X",
					systemPrompt: "P",
					wordBlacklist: [],
				})
			).status,
		).toBe(403)
	})
})
