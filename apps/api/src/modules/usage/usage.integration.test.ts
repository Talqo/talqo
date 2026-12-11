import { sql } from "@/db/client.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import { beforeEach, describe, expect, it } from "bun:test"

import * as service from "./usage.service.ts"

describe("provider usage ledger", () => {
	beforeEach(async () => {
		await sql`TRUNCATE usage_record, agent CASCADE`
	})

	it("counts agent consumption once, excludes configuration tests, and preserves unavailable usage", async () => {
		const owner = await agent.createAgent({ name: "Shop", systemPrompt: "Answer", wordBlacklist: [] })
		const id = await service.startUsage({
			purpose: "knowledge-base",
			agentId: owner.id,
			stage: "ingestion",
			provider: "test",
			model: "embedding",
		})
		await service.finishUsage(id, {
			outcome: "completed",
			result: { inputText: "ignored", outputText: "", usage: { inputTokens: 12, outputTokens: 0 } },
		})
		await service.finishUsage(id, { outcome: "failed" })
		const unavailable = await service.startUsage({
			purpose: "knowledge-base",
			agentId: owner.id,
			stage: "retrieval",
			provider: "test",
			model: "embedding",
		})
		await service.finishUsage(unavailable, { outcome: "failed" })
		const configuration = await service.startUsage({ purpose: "configuration", provider: "test", model: "text" })
		await service.finishUsage(configuration, {
			outcome: "completed",
			result: { inputText: "", outputText: "", usage: { inputTokens: 100, outputTokens: 50 } },
		})
		expect(await service.getDailyUsageTotalsByAgent(new Date(0), "all")).toEqual([
			{ agentId: owner.id, date: new Date().toISOString().slice(0, 10), inputTokens: 12, outputTokens: 0 },
		])
		expect(await service.getDailyUsageTotalsByAgent(new Date(0), [])).toEqual([])
		expect(
			(await sql`SELECT outcome, source, input_tokens, output_tokens FROM usage_record WHERE id = ${unavailable}`)[0],
		).toEqual({ outcome: "failed", source: "unavailable", input_tokens: null, output_tokens: null })
		await agent.deleteAgent(owner.id)
		await expect(service.finishUsage(id, { outcome: "failed" })).resolves.toBeUndefined()
		expect([...(await sql`SELECT id FROM usage_record`)]).toEqual([{ id: configuration }])
	})

	it("migrates historical and pending known chat consumption without estimating lost results", async () => {
		const migration = await Bun.file(new URL("../../../drizzle/0019_chat_analysis.sql", import.meta.url)).text()
		await sql.begin(async (tx) => {
			await tx`CREATE SCHEMA usage_migration_fixture`
			await tx`SET LOCAL search_path TO usage_migration_fixture, public`
			await tx`CREATE TABLE agent (id text PRIMARY KEY)`
			await tx`CREATE TABLE "user" (id text PRIMARY KEY)`
			await tx`CREATE TABLE conversation (id text PRIMARY KEY, agent_id text NOT NULL)`
			await tx`CREATE TABLE message (id text PRIMARY KEY)`
			await tx`CREATE TABLE generation_attempt (
				id text PRIMARY KEY, conversation_id text NOT NULL, provider_invoked boolean NOT NULL, estimated_input_tokens int,
				provider text, model text, final_outcome text, usage_input_tokens int, usage_output_tokens int,
				usage_recorded_at timestamptz, updated_at timestamptz NOT NULL,
				CONSTRAINT generation_attempt_usage_candidate_pair_check CHECK ((usage_input_tokens IS NULL) = (usage_output_tokens IS NULL))
			)`
			await tx`CREATE INDEX generation_attempt_usage_pending_idx ON generation_attempt (provider_invoked, usage_recorded_at)`
			await tx`CREATE TABLE usage_record (
				generation_attempt_id text PRIMARY KEY, agent_id text NOT NULL, conversation_id text NOT NULL,
				provider text NOT NULL, model text NOT NULL, outcome text NOT NULL,
				input_tokens int NOT NULL, output_tokens int NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
			)`
			await tx`INSERT INTO agent VALUES ('agent')`
			await tx`INSERT INTO conversation VALUES ('conversation', 'agent')`
			await tx`INSERT INTO generation_attempt
				(id, conversation_id, provider_invoked, provider, model, final_outcome, usage_input_tokens, usage_output_tokens, updated_at)
				VALUES ('saved', 'conversation', true, 'test', 'text', 'completed', 7, 3, '2026-01-01Z'),
					('pending', 'conversation', true, 'test', 'text', 'completed', 12, 4, '2026-01-02Z'),
					('lost', 'conversation', true, 'test', 'text', 'interrupted', NULL, NULL, '2026-01-03Z')`
			await tx`INSERT INTO usage_record VALUES ('saved', 'agent', 'conversation', 'test', 'text', 'completed', 7, 3, '2026-01-01Z')`
			for (const statement of migration
				.replaceAll('"public".', '"usage_migration_fixture".')
				.split("--> statement-breakpoint")) {
				if (statement.trim()) await tx.unsafe(statement)
			}
			expect([
				...(await tx`SELECT id, purpose, source, input_tokens, output_tokens, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM usage_record ORDER BY id`),
			]).toEqual([
				{
					id: "lost",
					purpose: "chat",
					source: "unavailable",
					input_tokens: null,
					output_tokens: null,
					day: "2026-01-03",
				},
				{ id: "pending", purpose: "chat", source: "estimated", input_tokens: 12, output_tokens: 4, day: "2026-01-02" },
				{ id: "saved", purpose: "chat", source: "estimated", input_tokens: 7, output_tokens: 3, day: "2026-01-01" },
			])
			await tx`DROP SCHEMA usage_migration_fixture CASCADE`
		})
	})
})
