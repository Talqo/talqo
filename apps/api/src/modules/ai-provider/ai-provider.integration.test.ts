import type { CredentialEnvelope } from "@/lib/credential-vault.ts"

import { app } from "@/app.ts"
import { env } from "@/config/env.ts"
import { sql } from "@/db/client.ts"
import { PROBLEM_CODES } from "@/http/problem.ts"
import { createCredentialVault } from "@/lib/credential-vault.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import { DEFAULT_PASSWORD, uniqueUsername } from "@/test-helpers.ts"
import { beforeEach, describe, expect, it } from "bun:test"

import { seed } from "./ai-provider.seed.ts"
import * as service from "./ai-provider.service.ts"

async function cookie(admin = true) {
	const username = uniqueUsername()
	if (admin) await roles.bootstrapAdmin({ username, password: DEFAULT_PASSWORD })
	else await identity.createUser({ username, password: DEFAULT_PASSWORD })
	const response = await app.request("/api/auth/login", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ username, password: DEFAULT_PASSWORD }),
	})
	const result = response.headers.get("set-cookie")?.split(";")[0]
	if (!result) throw new Error("Expected session")
	return result
}
const input = {
	name: "Main",
	providerId: "openai" as const,
	authMode: "static" as const,
	settings: {},
	credentials: { apiKey: "database-secret" },
	concurrencyLimit: 10,
}
const models = (id: string, expectedRevision = 0) => ({
	expectedRevision,
	text: { connectionId: id, modelId: "gpt-5", reasoningEffort: "high" },
	embedding: { connectionId: id, modelId: "text-embedding-3-small", reasoningEffort: null },
	smallText: null,
})
function request(path: string, token: string, method = "GET", body?: unknown) {
	const headers: Record<string, string> = { Cookie: token }
	const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers }
	if (body != null) {
		headers["Content-Type"] = "application/json"
		init.body = JSON.stringify(body)
	}
	return app.request(`/api${path}`, init)
}

function streamEvent(
	choices: Array<unknown>,
	usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
) {
	return `data: ${JSON.stringify({ id: "request", object: "chat.completion.chunk", created: 1, model: "text", choices, usage })}\n\n`
}

describe("AI provider management", () => {
	beforeEach(async () => {
		await sql`TRUNCATE usage_record, ai_provider_selections, ai_provider_settings, ai_provider_connections, permission_grant, invitation, session, "user" CASCADE`
	})
	it("persists consumption for generated text, streamed text, and embeddings through the provider boundary", async () => {
		const external = Bun.serve({
			port: 0,
			async fetch(req) {
				const body = (await req.json()) as { stream?: boolean }
				if (req.url.endsWith("/embeddings"))
					return Response.json({
						data: [{ index: 0, embedding: [1, 0] }],
						usage: { prompt_tokens: 2, total_tokens: 2 },
					})
				if (body.stream) {
					return new Response(
						streamEvent([{ index: 0, delta: { content: "Answer" }, finish_reason: null }]) +
							streamEvent([{ index: 0, delta: {}, finish_reason: "stop" }]) +
							streamEvent([], { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 }) +
							"data: [DONE]\n\n",
						{ headers: { "content-type": "text/event-stream" } },
					)
				}
				return Response.json({
					id: "request",
					object: "chat.completion",
					created: 1,
					model: "text",
					choices: [{ index: 0, message: { role: "assistant", content: "Answer" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
				})
			},
		})
		try {
			const connection = await service.createConnection({
				...input,
				providerId: "openai-compatible",
				settings: { baseURL: `${external.url.origin}/v1` },
			})
			await service.saveConfiguration(models(connection.id))
			const owner = await agent.createAgent({ name: "Usage shop", systemPrompt: "Answer", wordBlacklist: [] })
			const attribution = { purpose: "configuration" as const }
			const text = await service.prepareBackgroundTextOperation({ role: "text", timeoutMs: 2000 })
			expect(
				(await text.generate({ messages: [{ role: "user", content: "Question" }], maxOutputTokens: 20 }, attribution))
					.text,
			).toBe("Answer")
			const stream = await service.prepareTextOperation({
				messages: [{ role: "user", content: "Question" }],
				maxOutputTokens: 20,
				timeoutMs: 2000,
				sessionId: "usage-test",
			})
			expect(
				(await Array.fromAsync(stream.invoke(new AbortController().signal, attribution))).filter(
					(part) => part.type === "text",
				),
			).toEqual([{ type: "text", text: "Answer" }])
			const embedding = await service.prepareEmbeddingOperation()
			expect(
				await embedding.embed("Question", { purpose: "knowledge-base", agentId: owner.id, stage: "retrieval" }),
			).toEqual([1, 0])
			expect([
				...(await sql`SELECT purpose, source, outcome, input_tokens, output_tokens FROM usage_record ORDER BY input_tokens`),
			]).toEqual([
				{ purpose: "knowledge-base", source: "reported", outcome: "completed", input_tokens: 2, output_tokens: 0 },
				{ purpose: "configuration", source: "reported", outcome: "completed", input_tokens: 7, output_tokens: 3 },
				{ purpose: "configuration", source: "reported", outcome: "completed", input_tokens: 11, output_tokens: 4 },
			])
		} finally {
			await external.stop(true)
		}
	})
	it("protects every management endpoint with the existing permission", async () => {
		const token = await cookie(false)
		const { expectedRevision: _revision, ...testDraft } = models("missing")
		for (const [path, method, body] of [
			["/ai-provider-connections", "GET", undefined],
			["/ai-provider-connections", "POST", input],
			["/ai-provider-configuration/test", "POST", testDraft],
			["/ai-provider-configuration", "PUT", models("missing")],
		] as const) {
			const response = await request(path, token, method, body)
			expect(response.status, `${method} ${path}: ${await response.text()}`).toBe(403)
		}
	})
	it("persists encrypted connections independently and atomically saves selections", async () => {
		const token = await cookie()
		const created = await request("/ai-provider-connections", token, "POST", input)
		expect(created.status).toBe(200)
		const connection = (await created.json()) as { id: string }
		expect(JSON.stringify(connection)).not.toContain("database-secret")
		expect(JSON.stringify(await sql`SELECT credentials FROM ai_provider_connections`)).not.toContain("database-secret")
		expect((await service.getConfiguration()).revision).toBe(0)
		expect((await request("/ai-provider-configuration", token, "PUT", models(connection.id))).status).toBe(200)
		expect((await request("/ai-provider-configuration", token, "PUT", models(connection.id))).status).toBe(409)
		expect((await request("/ai-provider-connections", token, "POST", { ...input, name: "Other" })).status).toBe(200)
		expect((await service.getConfiguration()).revision).toBe(1)
		const invalid = models(connection.id, 1)
		invalid.embedding.connectionId = "missing"
		expect((await request("/ai-provider-configuration", token, "PUT", invalid)).status).toBe(400)
		expect((await service.getConfiguration()).embedding?.connectionId).toBe(connection.id)
	})
	it("rejects an update that omits the request limit instead of resetting it", async () => {
		const token = await cookie()
		const connection = await service.createConnection({ ...input, concurrencyLimit: 25 })
		const { concurrencyLimit: _limit, ...withoutLimit } = input
		const response = await request(`/ai-provider-connections/${connection.id}`, token, "PUT", {
			...withoutLimit,
			expectedRevision: connection.revision,
		})
		expect(response.status).toBe(400)
		expect((await service.listConnections()).find(({ id }) => id === connection.id)?.concurrencyLimit).toBe(25)
	})
	it("reports missing credentials as a client error when discovering models", async () => {
		const token = await cookie()
		const connection = await service.createConnection(input)
		await sql`UPDATE ai_provider_connections SET credentials = NULL WHERE id = ${connection.id}`
		const response = await request(`/ai-provider-connections/${connection.id}/models`, token, "POST")
		expect(response.status).toBe(400)
		expect(((await response.json()) as { code: string }).code).toBe(PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION)
	})
	it("serializes deletion against a concurrent model save and never cascades selections", async () => {
		const connection = await service.createConnection(input)
		const outcomes = await Promise.allSettled([
			service.saveConfiguration(models(connection.id)),
			service.removeConnection(connection.id, connection.revision),
		])
		expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1)
		const configuration = await service.getConfiguration()
		const remaining = await service.listConnections()
		const saved = configuration.text !== null
		expect(remaining.some(({ id }) => id === configuration.text?.connectionId)).toBe(saved)
		expect(remaining).toHaveLength(saved ? 1 : 0)
		const removal = await service.removeConnection(connection.id, 1).then(
			() => null,
			(cause: unknown) => cause,
		)
		const problemCode =
			removal !== null && typeof removal === "object" && "problemCode" in removal ? removal.problemCode : null
		expect(problemCode).toBe(
			saved ? PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION : PROBLEM_CODES.CONFIGURATION_CONFLICT,
		)
	})
	it("hard deletes an unused connection and requires fresh credentials after endpoint edits", async () => {
		const token = await cookie()
		const connection = await service.createConnection({
			...input,
			providerId: "openai-compatible",
			settings: { baseURL: "https://old.test/v1" },
		})
		const { credentials: _credentials, ...edit } = input
		const response = await request(`/ai-provider-connections/${connection.id}`, token, "PUT", {
			...edit,
			providerId: "openai-compatible",
			settings: { baseURL: "https://new.test/v1" },
			expectedRevision: 1,
		})
		expect(response.status).toBe(400)
		expect(
			(await request(`/ai-provider-connections/${connection.id}`, token, "DELETE", { expectedRevision: 1 })).status,
		).toBe(200)
		expect(await sql`SELECT credentials FROM ai_provider_connections`).toHaveLength(0)
	})
	it("can replace and remove a migrated connection without re-entering its obsolete credentials", async () => {
		const previous = await service.createConnection(input)
		await service.saveConfiguration(models(previous.id))
		const embeddingIdentity = (await service.prepareEmbeddingOperation()).key
		await sql`UPDATE ai_provider_connections SET credentials = NULL WHERE id = ${previous.id}`
		expect(await service.canGenerateText()).toBe(false)
		const replacement = await service.createConnection({ ...input, name: "Replacement" })
		await service.saveConfiguration(models(replacement.id, 1))
		expect(await service.canGenerateText()).toBe(true)
		expect((await service.prepareEmbeddingOperation()).key).toBe(embeddingIdentity)
		await service.removeConnection(previous.id, previous.revision)
		expect((await service.listConnections()).map(({ id }) => id)).toEqual([replacement.id])
	})
	it("reuses its own seeded connection and never overwrites an operator connection", async () => {
		const operator = await service.createConnection({ ...input, name: "Production", concurrencyLimit: 3 })
		const values = {
			TALQO_SEED_AI_BASE_URL: "https://seed.test/v1",
			TALQO_SEED_AI_API_KEY: "seed-secret",
			TALQO_SEED_TEXT_MODEL: "text",
			TALQO_SEED_EMBEDDING_MODEL: "embed",
		}
		const previous = Object.fromEntries(Object.keys(values).map((key) => [key, Bun.env[key]]))
		try {
			Object.assign(Bun.env, values)
			await seed()
			await seed()
			const connections = await service.listConnections()
			expect(connections).toHaveLength(2)
			expect(connections.find(({ id }) => id === operator.id)?.concurrencyLimit).toBe(3)
			expect(await service.canGenerateText()).toBe(true)
			expect((await service.getConfiguration()).smallText).toBeNull()
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete Bun.env[key]
				else Bun.env[key] = value
			}
		}
	})
	it.each(["text", "separate"])("migrates %s model selections and discards obsolete credentials", async (source) => {
		const vault = createCredentialVault(env.APP_SECRET, "talqo:ai-provider-credentials:v1")
		const text = {
			providerId: "openai",
			modelId: "gpt-5",
			authMode: "static",
			settings: {},
			credentials: vault.encrypt({ apiKey: "old-text" }, { configId: "singleton", providerId: "openai", role: "text" }),
		}
		const embedding = {
			...text,
			modelId: "text-embedding-3-small",
			credentialSource: source,
			credentials:
				source === "text"
					? null
					: vault.encrypt(
							{ apiKey: "old-embedding" },
							{ configId: "singleton", providerId: "openai", role: "embedding" },
						),
		}
		const migration = await Bun.file(
			new URL("../../../drizzle/0016_ai-provider-connections.sql", import.meta.url),
		).text()
		await sql.begin(async (tx) => {
			await tx`CREATE SCHEMA migration_fixture`
			await tx`SET LOCAL search_path TO migration_fixture`
			await tx`CREATE TABLE ai_provider_config (id text, revision int, text_config jsonb, embedding_config jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`
			await tx`INSERT INTO ai_provider_config (id, revision, text_config, embedding_config) VALUES ('singleton', 7, ${JSON.stringify(text)}::jsonb, ${JSON.stringify(embedding)}::jsonb)`
			for (const statement of migration
				.replaceAll('"public".', '"migration_fixture".')
				.split("--> statement-breakpoint")) {
				if (statement.trim()) await tx.unsafe(statement)
			}
			const rows = await tx<
				Array<{ id: string; credentials: CredentialEnvelope | null; concurrency_limit: number }>
			>`SELECT * FROM ai_provider_connections ORDER BY id`
			expect(rows).toHaveLength(source === "text" ? 1 : 2)
			for (const row of rows) {
				expect(row.credentials).toBeNull()
				expect(row.concurrency_limit).toBe(10)
			}
			const [selection] = await tx`SELECT * FROM ai_provider_selections WHERE role = 'embedding'`
			expect(selection?.connection_id).toBe(source === "text" ? "legacy-text" : "legacy-embedding")
			expect((await tx`SELECT revision FROM ai_provider_settings`)[0]?.revision).toBe(7)
			await tx`DROP SCHEMA migration_fixture CASCADE`
		})
	})
})
