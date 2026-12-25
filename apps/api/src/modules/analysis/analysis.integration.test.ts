import { app } from "@/app.ts"
import { db, sql } from "@/db/client.ts"
import { seed } from "@/db/seed.ts"
import { stdoutWideEventLog } from "@/http/wide-event-stdout.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import * as provider from "@/modules/ai-provider/ai-provider.service.ts"
import * as conversation from "@/modules/conversation/conversation.service.ts"
import * as embed from "@/modules/embed/embed.service.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import * as stats from "@/modules/stats/stats.service.ts"
import * as usage from "@/modules/usage/usage.service.ts"
import { DEFAULT_PASSWORD, expectConcealedResource, giveRole, testAdminId, uniqueUsername } from "@/test-helpers.ts"
import { DEFAULT_WIDGET_APPEARANCE } from "@talqo/shared/widget-appearance"
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { z } from "zod"

import * as analysisRepository from "./analysis.repository.ts"
import * as service from "./analysis.service.ts"
import { StaleAnalysisWorkerError } from "./analysis.types.ts"

const requestSchema = z.object({
	model: z.string(),
	messages: z.array(z.object({ role: z.string(), content: z.string() })).optional(),
	input: z.union([z.string(), z.array(z.string())]).optional(),
})
const sourceSchema = z.array(
	z
		.object({
			id: z.string(),
			role: z.enum(["user", "assistant"]),
			text: z.string(),
			outcome: z.string(),
		})
		.strict(),
)
const groupInput = z.object({
	items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().nullable() })),
})
const mergeInput = z.object({
	pairs: z.array(
		z.object({
			first: z.string(),
			second: z.string(),
			a: z.object({ title: z.string() }),
			b: z.object({ title: z.string() }),
		}),
	),
})
const servers: Array<ReturnType<typeof Bun.serve>> = []
beforeEach(async () => {
	await sql`TRUNCATE agent, ai_provider_connections CASCADE`
})
afterEach(async () => {
	for (const server of servers.splice(0)) await server.stop(true)
})

it("seeds a saved report with repeatable memberships and evidence from seeded conversations", async () => {
	const previous = Bun.env.TALQO_ALLOW_INSECURE_SEED
	Bun.env.TALQO_ALLOW_INSECURE_SEED = "true"
	try {
		const actorId = await testAdminId()
		const input = { agentId: "11111111-1111-4111-8111-111111111111", page: 1 }
		await seed()
		const first = await service.listReports(input, actorId)
		expect(first.total).toBe(1)
		const report = first.latest
		if (!report) throw new Error("Missing seeded report")
		expect(report).toMatchObject({ status: "ready", revision: 1, empty: false, retryable: false })
		for (const kind of ["finding", "question"] as const) {
			const page = await service.listItems(report.id, kind, 1, actorId)
			expect(page.total).toBe(3)
			expect(page.items.map((item) => item.chatCount)).toEqual([2, 2, 2])
			expect(new Set(page.items.map((item) => item.category))).toEqual(
				kind === "finding" ? new Set(["no_answer", "unclear_answer", "customer_request"]) : new Set([null]),
			)
			for (const item of page.items) {
				const evidence = await service.itemEvidence(report.id, item.id, actorId)
				expect(evidence.examples).toHaveLength(2)
				for (const example of evidence.examples) {
					const source = await conversation.getConversationTranscript(example.conversationId, actorId)
					expect(source.agentId).toBe(input.agentId)
					const text = JSON.stringify(source.messages)
					for (const message of example.messages) expect(text).toContain(message.quote)
				}
			}
		}
		await sql`ALTER TABLE analysis_report ADD CONSTRAINT reject_seed_report
			CHECK (id <> 'dddddddd-0000-4000-8000-000000000001') NOT VALID`
		try {
			await expect(seed()).rejects.toThrow()
			expect((await service.listReports(input, actorId)).total).toBe(0)
		} finally {
			await sql`ALTER TABLE analysis_report DROP CONSTRAINT reject_seed_report`
		}
		await seed()
		const again = await service.listReports(input, actorId)
		expect(again.total).toBe(1)
		expect(again.latest?.id).toBe(report.id)
		expect((await service.listItems(report.id, "question", 1, actorId)).items.map((item) => item.chatCount)).toEqual([
			2, 2, 2,
		])
	} finally {
		if (previous === undefined) delete Bun.env.TALQO_ALLOW_INSECURE_SEED
		else Bun.env.TALQO_ALLOW_INSECURE_SEED = previous
	}
})

function controlledProvider() {
	const failures = new Set<string>()
	const embeddingFailures = new Set<string>()
	const extractions: Array<string> = []
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	let block = false
	let peak = 0
	let active = 0
	let embeddingOverride: Array<number> | undefined
	let observationQuotes: Array<string> | undefined
	let finishReason = "stop"
	let emptyExtraction = false
	let responseStatus: number | undefined
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			active += 1
			peak = Math.max(peak, active)
			try {
				const body = requestSchema.parse(await request.json())
				if (request.url.endsWith("/embeddings")) {
					const inputs = typeof body.input === "string" ? [body.input] : (body.input ?? [])
					if ([...embeddingFailures].some((text) => inputs.some((input) => input.includes(text))))
						return Response.json(
							{ error: { message: "Controlled embedding failure" } },
							{ status: 503, headers: { "retry-after-ms": "1" } },
						)
					return Response.json({
						data: inputs.map((text, index) => ({
							index,
							embedding: embeddingOverride ?? (text.includes("shipping") ? [1, 0, 0] : [0, 1, 0]),
						})),
						usage: { prompt_tokens: 2, total_tokens: 2 },
					})
				}
				const system = body.messages?.find((message) => message.role === "system")?.content ?? ""
				const input: unknown = JSON.parse(body.messages?.at(-1)?.content ?? "null")
				let output: object
				if (system.startsWith("Analyze the recorded")) {
					const messages = sourceSchema.parse(input)
					const user = messages.find((message) => message.role === "user")
					const assistant = messages.find((message) => message.role === "assistant")
					if (!user) throw new Error("Missing customer question")
					extractions.push(user.text)
					entered.resolve()
					if (block) await release.promise
					if (responseStatus)
						return Response.json({ error: { message: "Controlled rejection" } }, { status: responseStatus })
					if (failures.has(user.text))
						return Response.json(
							{ error: { message: "Controlled failure" } },
							{ status: 503, headers: { "retry-after-ms": "1" } },
						)
					const isRequest = user.text === "Please add accessible invoices."
					const price = user.text === "How much does shipping cost?" || user.text === "What is the shipping fee?"
					let text = "Other customer question"
					if (isRequest) text = "Add accessible invoices"
					else if (price) text = "What does shipping cost?"
					const evidence = [{ messageId: user.id, quote: user.text }]
					const unanswered = assistant?.text === "Delivery takes 2 days."
					output = {
						needs: [{ id: "n1", text, evidence }],
						observations:
							isRequest || unanswered
								? (observationQuotes ?? [user.text]).map((quote, index) => {
										const sourceEvidence = [{ messageId: user.id, quote }]
										return {
											id: `o${index + 1}`,
											category: isRequest ? "customer_request" : "no_answer",
											text: isRequest ? "Accessible invoices requested" : "Shipping price unanswered",
											advice: "",
											needIds: ["n1"],
											evidence: unanswered
												? [...sourceEvidence, { messageId: assistant.id, quote: assistant.text }]
												: sourceEvidence,
										}
									})
								: [],
					}
					if (emptyExtraction) output = { needs: [], observations: [] }
				} else if (system.startsWith("Group equivalent")) {
					const { items } = groupInput.parse(input)
					const groups = Map.groupBy(items, (item) => `${item.category}:${item.text}`)
					output = {
						groups: [...groups.values()].map((members) => ({
							title: members[0]?.text,
							explanation: "Supported by the linked conversations.",
							advice: "",
							sourceIds: members.map((item) => item.id),
						})),
					}
				} else {
					const { pairs } = mergeInput.parse(input)
					output = {
						equivalentPairs: pairs
							.filter((pair) => pair.a.title === pair.b.title)
							.map(({ first, second }) => ({ first, second })),
					}
				}
				return Response.json({
					id: "analysis-test",
					object: "chat.completion",
					created: 1,
					model: body.model,
					choices: [
						{ index: 0, message: { role: "assistant", content: JSON.stringify(output) }, finish_reason: finishReason },
					],
					usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
				})
			} finally {
				active -= 1
			}
		},
	})
	servers.push(server)
	return {
		server,
		failures,
		embeddingFailures,
		extractions,
		entered,
		release,
		setBlock: (value: boolean) => {
			block = value
		},
		peak: () => peak,
		setEmbedding: (value: Array<number> | undefined) => {
			embeddingOverride = value
		},
		setObservationQuotes: (quotes: Array<string>) => {
			observationQuotes = quotes
		},
		setFinishReason: (value: string) => {
			finishReason = value
		},
		setEmptyExtraction: () => {
			emptyExtraction = true
		},
		setResponseStatus: (value: number | undefined) => {
			responseStatus = value
		},
	}
}
async function setup() {
	const actorId = await testAdminId()
	const createdAgent = await agent.createAgent({ name: "Analysis shop", systemPrompt: "Answer", wordBlacklist: [] })
	const createdEmbed = await embed.createEmbed(
		{ agentId: createdAgent.id, name: "Shop", appearance: DEFAULT_WIDGET_APPEARANCE },
		actorId,
	)
	const external = controlledProvider()
	const connection = await provider.createConnection({
		name: "Controlled",
		providerId: "openai-compatible",
		authMode: "static",
		settings: { baseURL: `${external.server.url.origin}/v1` },
		credentials: { apiKey: "test-only" },
		concurrencyLimit: 2,
	})
	const config = await provider.getConfiguration()
	await provider.saveConfiguration({
		expectedRevision: config.revision,
		text: { connectionId: connection.id, modelId: "text", reasoningEffort: null },
		smallText: { connectionId: connection.id, modelId: "small", reasoningEffort: null },
		embedding: { connectionId: connection.id, modelId: "embed", reasoningEffort: null },
	})
	async function chat(
		question: string,
		answer = "Shipping costs 5 euros.",
		outcome: "completed" | "cancelled" = "completed",
	) {
		const chats = conversation.createConversationService({
			dailyLimit: 100,
			concurrencyLimit: 2,
			maxInputCharacters: 400_000,
			maxOutputTokens: 100,
			timeoutMs: 2000,
			prepare: async () => ({
				provider: "openai-compatible",
				model: "test-chat",
				async *invoke() {
					if (answer) yield { type: "text" as const, text: answer }
					yield {
						type: "finish" as const,
						outcome,
						provider: "openai-compatible" as const,
						model: "test-chat",
						usage: { inputTokens: 1, outputTokens: 1 },
					}
				},
			}),
		})
		const sent = await chats.send(
			{
				embedToken: createdEmbed.embedToken,
				credential: crypto.randomUUID(),
				requestId: crypto.randomUUID(),
				networkHash: crypto.randomUUID(),
				text: question,
			},
			() => {},
		)
		await sent.done
	}
	const input = {
		agentId: createdAgent.id,
		period: "30" as const,
		language: "en" as const,
		requestId: crypto.randomUUID(),
	}
	return { actorId, createdAgent, createdEmbed, external, chat, input, connection }
}
async function changeTextModel() {
	const config = await provider.getConfiguration()
	if (!config.text || !config.embedding) throw new Error("Missing test models")
	await provider.saveConfiguration({
		expectedRevision: config.revision,
		text: { ...config.text, modelId: "changed" },
		smallText: config.smallText,
		embedding: { ...config.embedding, reasoningEffort: null },
	})
}
async function retryToReady(reportId: string, actorId: string) {
	await service.retryReport(reportId, crypto.randomUUID(), actorId)
	await service.processNextReportInternal()
	return service.getReport(reportId, actorId)
}
function apiRoute(method: "GET" | "POST", suffix: string) {
	const route = app.routes.find((candidate) => candidate.method === method && candidate.path.endsWith(suffix))
	if (!route) throw new Error(`Missing ${method} route ending with ${suffix}`)
	return route.path
}
function apiPath(method: "GET" | "POST", suffix: string, params: Record<string, string>) {
	return Object.entries(params).reduce(
		(path, [name, value]) => path.replace(`:${name}`, value),
		apiRoute(method, suffix),
	)
}

describe("analysis reports", () => {
	it("runs the real pipeline, counts distinct source chats, links evidence, and reuses completed extraction", async () => {
		const fixture = await setup()
		await fixture.chat("How much does shipping cost?", "Delivery takes 2 days.")
		await fixture.chat("What is the shipping fee?")
		await fixture.chat("Please add accessible invoices.", "", "cancelled")
		const first = await service.createReport(fixture.input, fixture.actorId)
		expect((await service.createReport(fixture.input, fixture.actorId)).id).toBe(first.id)
		await service.processNextReportInternal()
		expect(await service.getReport(first.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		const questions = await service.listItems(first.id, "question", 1, fixture.actorId)
		expect(questions.pageSize).toBe(5)
		expect(questions.total).toBe(1)
		expect(questions.items.map(({ chatCount }) => chatCount)).toEqual([2])
		const findings = await service.listItems(first.id, "finding", 1, fixture.actorId)
		expect(findings.total).toBe(2)
		expect(findings.items.map(({ chatCount }) => chatCount)).toEqual([1, 1])
		expect(new Set(findings.items.map(({ category }) => category))).toEqual(new Set(["customer_request", "no_answer"]))
		const finding = findings.items.find((item) => item.category === "no_answer")
		if (!finding) throw new Error("Missing answer gap")
		const evidence = await service.itemEvidence(first.id, finding.id, fixture.actorId)
		expect(evidence.examples).toHaveLength(1)
		const example = evidence.examples[0]
		if (!example) throw new Error("Missing source example")
		expect((await conversation.getConversationTranscript(example.conversationId, fixture.actorId)).agentId).toBe(
			fixture.createdAgent.id,
		)
		expect(await service.listItems(first.id, "question", 999, fixture.actorId)).toMatchObject({ items: [], total: 1 })
		const calls = fixture.external.extractions.length
		const second = await service.createReport({ ...fixture.input, requestId: crypto.randomUUID() }, fixture.actorId)
		await service.processNextReportInternal()
		expect((await service.getReport(second.id, fixture.actorId)).status).toBe("ready")
		expect(fixture.external.extractions).toHaveLength(calls)
		expect(fixture.external.peak()).toBeLessThanOrEqual(2)
		const [analysis] = await sql`SELECT count(*)::int AS count FROM usage_record WHERE purpose = 'analysis'`
		expect(analysis?.count).toBeGreaterThan(0)
		expect(
			(await usage.getDailyUsageTotalsByAgent(new Date(0), "all")).reduce((sum, day) => sum + day.inputTokens, 0),
		).toBeGreaterThan(0)
	})
	it("lists an agent's reports across periods with its latest result and active run", async () => {
		const fixture = await setup()
		const first = await service.createReport(fixture.input, fixture.actorId)
		const input = { agentId: fixture.createdAgent.id, page: 1 }
		expect(await service.listReports(input, fixture.actorId)).toMatchObject({
			total: 1,
			latest: null,
			active: { id: first.id },
		})
		await service.processNextReportInternal()
		const second = await service.createReport(
			{ ...fixture.input, period: "7", requestId: crypto.randomUUID() },
			fixture.actorId,
		)
		expect(await service.listReports(input, fixture.actorId)).toMatchObject({
			total: 2,
			latest: { id: first.id },
			active: { id: second.id },
			reports: [
				{ id: second.id, period: "7" },
				{ id: first.id, period: "30" },
			],
		})
		await service.processNextReportInternal()
		expect(await service.listReports(input, fixture.actorId)).toMatchObject({
			total: 2,
			latest: { id: second.id, period: "7" },
			active: null,
		})
	})
	it("loads source availability for full history pages without per-report queries", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		const first = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		await sql`
			INSERT INTO analysis_report
				(id, agent_id, language, period, until_at, extraction_key, text_key, embedding_key,
				 pipeline_version, status, snapshot_ready, revision)
			SELECT ${first.id} || '-' || i, agent_id, language, period, until_at,
				extraction_key, text_key, embedding_key, pipeline_version, 'ready', true, 1
			FROM analysis_report CROSS JOIN generate_series(1, 20) AS i WHERE id = ${first.id}
		`
		const active = await service.createReport({ ...fixture.input, requestId: crypto.randomUUID() }, fixture.actorId)
		const queries = spyOn(db, "select")
		try {
			await service.listReports({ agentId: fixture.createdAgent.id, page: 999 }, fixture.actorId)
			const emptyPageQueries = queries.mock.calls.length
			queries.mockClear()
			const history = await service.listReports({ agentId: fixture.createdAgent.id, page: 1 }, fixture.actorId)
			expect(queries.mock.calls.length).toBe(emptyPageQueries)
			expect(history.reports).toHaveLength(20)
			expect(history.latest).toMatchObject({ empty: true })
			expect(history.active).toMatchObject({ id: active.id, empty: false })
			expect(history.reports.filter((report) => report.id !== active.id).every((report) => report.empty)).toBe(true)
			expect(await service.getReport(first.id, fixture.actorId)).toMatchObject({ empty: false })
		} finally {
			queries.mockRestore()
		}
	})
	it("shows one supporting observation per example in source-message order", async () => {
		const fixture = await setup()
		const questions = [
			"How much does shipping cost?",
			"What is the shipping fee?",
			"What will delivery cost?",
			"How much must I pay for delivery?",
		]
		await fixture.chat(questions.join(" "), "Delivery takes 2 days.")
		fixture.external.setObservationQuotes(questions)
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		const findings = await service.listItems(report.id, "finding", 1, fixture.actorId)
		expect(findings.items).toHaveLength(1)
		const finding = findings.items[0]
		if (!finding) throw new Error("Missing answer gap")
		expect(finding.chatCount).toBe(1)
		expect(await service.listItems(report.id, "question", 1, fixture.actorId)).toMatchObject({ items: [], total: 0 })
		const { examples } = await service.itemEvidence(report.id, finding.id, fixture.actorId)
		expect(examples).toHaveLength(1)
		expect(examples[0]?.messages).toHaveLength(2)
		expect(examples[0]?.messages.map(({ role }) => role)).toEqual(["user", "assistant"])
		const firstMessage = examples[0]?.messages[0]
		if (!firstMessage) throw new Error("Missing supporting quotation")
		expect(questions).toContain(firstMessage.quote)
	})
	it("acknowledges accepted submissions after the configured models change", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setEmbedding([0, 0, 0])
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		const retryId = crypto.randomUUID()
		await service.retryReport(report.id, retryId, fixture.actorId)
		await changeTextModel()
		expect((await service.createReport(fixture.input, fixture.actorId)).id).toBe(report.id)
		expect((await service.retryReport(report.id, retryId, fixture.actorId)).id).toBe(report.id)
		expect((await service.listReports({ agentId: fixture.createdAgent.id, page: 1 }, fixture.actorId)).total).toBe(1)
	})
	it("does not publish ungrouped counts for invalid embeddings and can retry the failed work", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		await fixture.chat("How much does shipping cost?")
		fixture.external.setEmbedding([0, 0, 0])
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			retryable: true,
			revision: 0,
		})
		expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toEqual([])
		fixture.external.setEmbedding(undefined)
		await service.retryReport(report.id, crypto.randomUUID(), fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toMatchObject([{ chatCount: 2 }])
	})
	it("publishes an empty report when recorded conversations contain no extracted needs", async () => {
		const fixture = await setup()
		await fixture.chat("Hello!")
		fixture.external.setEmptyExtraction()
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toEqual([])
		expect((await service.listItems(report.id, "finding", 1, fixture.actorId)).items).toEqual([])
	})
	it("retains provider consumption when truncated output fails the report", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setFinishReason("length")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ error: "output_limit" })
		const records = await sql`SELECT outcome, input_tokens, output_tokens FROM usage_record WHERE purpose = 'analysis'`
		expect(records).toHaveLength(1)
		expect(records[0]).toMatchObject({ outcome: "completed", input_tokens: 10, output_tokens: 5 })
		const overview = await stats.getStatsOverview({ days: 30 }, fixture.actorId)
		expect(overview.totals).toEqual({ conversations: 1, messages: 2, inputTokens: 10, outputTokens: 5 })
	})
	it("reports invalid model configuration when retrying without accepting the retry", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setEmbedding([0, 0, 0])
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		await sql`DELETE FROM ai_provider_selections WHERE role='text'`
		await expect(service.retryReport(report.id, crypto.randomUUID(), fixture.actorId)).rejects.toMatchObject({
			problemCode: "invalid-ai-provider-configuration",
			status: 400,
		})
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "failed", retryable: true })
	})
	it("saves an empty result without inference and denies reads and runs outside the agent scope", async () => {
		const fixture = await setup()
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		expect(fixture.external.extractions).toEqual([])
		expect(await sql`SELECT id FROM usage_record WHERE purpose = 'analysis'`).toHaveLength(0)
		const reader = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		await giveRole(reader.id, ["conversations:read"], [fixture.createdAgent.id])
		expect((await service.getReport(report.id, reader.id)).id).toBe(report.id)
		await expect(
			service.createReport({ ...fixture.input, requestId: crypto.randomUUID() }, reader.id),
		).rejects.toMatchObject({ problemCode: "permission-denied" })
		const outsider = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		const otherAgent = await agent.createAgent({ name: "Other scope", systemPrompt: "Answer", wordBlacklist: [] })
		await giveRole(outsider.id, ["conversations:read"], [otherAgent.id])
		await expectConcealedResource(
			outsider.id,
			apiPath("GET", "/reports/:reportId", { reportId: report.id }),
			apiPath("GET", "/reports/:reportId", { reportId: crypto.randomUUID() }),
		)
	})
	it("retries unfinished work against the saved snapshot and rejects incompatible configuration", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		await fixture.chat("Broken question?")
		fixture.external.failures.add("Broken question?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "incomplete",
			retryable: true,
			revision: 1,
		})
		await sql`UPDATE message SET parts=${JSON.stringify([{ type: "text", text: "Changed after capture" }])}::jsonb WHERE role='user'`
		const successfulCalls = fixture.external.extractions.filter((text) => text === "What is the shipping fee?").length
		fixture.external.failures.clear()
		const requestId = crypto.randomUUID()
		await service.retryReport(report.id, requestId, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 2 })
		expect(fixture.external.extractions).not.toContain("Changed after capture")
		expect(fixture.external.extractions.filter((text) => text === "What is the shipping fee?")).toHaveLength(
			successfulCalls,
		)
		await service.retryReport(report.id, requestId, fixture.actorId)
		expect((await service.getReport(report.id, fixture.actorId)).status).toBe("ready")
		const next = await service.createReport({ ...fixture.input, requestId: crypto.randomUUID() }, fixture.actorId)
		await service.cancelReport(next.id, fixture.actorId)
		await changeTextModel()
		await expect(service.retryReport(next.id, crypto.randomUUID(), fixture.actorId)).rejects.toMatchObject({
			problemCode: "analysis-not-retryable",
		})
	})
	it("cancels active inference without publishing late results and cleans up with the agent", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setBlock(true)
		const report = await service.createReport(fixture.input, fixture.actorId)
		const running = service.processNextReportInternal()
		await fixture.external.entered.promise
		expect((await service.cancelReport(report.id, fixture.actorId)).status).toBe("cancelled")
		await running
		fixture.external.setBlock(false)
		fixture.external.release.resolve()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "cancelled", revision: 0 })
		expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toEqual([])
		await embed.deleteEmbed(fixture.createdEmbed.id, fixture.actorId)
		await agent.deleteAgent(fixture.createdAgent.id)
		for (const table of [
			"analysis_report",
			"analysis_source",
			"analysis_extraction",
			"analysis_embedding",
			"usage_record",
		]) {
			const rows = await sql.unsafe(`SELECT count(*)::int AS count FROM ${table}`)
			expect(rows[0]?.count).toBe(0)
		}
	})
	it("keeps processing through a transient ownership check failure", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setBlock(true)
		const owned = spyOn(analysisRepository, "isOwned").mockRejectedValueOnce(new Error("Database unavailable"))
		try {
			const report = await service.createReport(fixture.input, fixture.actorId)
			const running = service.processNextReportInternal()
			await fixture.external.entered.promise
			await Bun.sleep(1100)
			fixture.external.setBlock(false)
			fixture.external.release.resolve()
			await running
			expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		} finally {
			owned.mockRestore()
		}
	})
	it("fences an interrupted worker and resumes its captured source with a new lease", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setBlock(true)
		const report = await service.createReport(fixture.input, fixture.actorId)
		const running = service.processNextReportInternal()
		await fixture.external.entered.promise
		await sql`UPDATE analysis_report SET lease_token=${crypto.randomUUID()} WHERE id=${report.id}`
		fixture.external.setBlock(false)
		fixture.external.release.resolve()
		await running
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "running", revision: 0 })
		expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toEqual([])
		await sql`UPDATE message SET parts=${JSON.stringify([{ type: "text", text: "Changed after interruption" }])}::jsonb WHERE role='user'`
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
		expect(fixture.external.extractions).toEqual(["What is the shipping fee?", "What is the shipping fee?"])
	})
	it.each(["complete", "cancel", "fail"] as const)(
		"only makes a batched snapshot usable after complete capture (%s)",
		async (outcome) => {
			const fixture = await setup()
			for (let index = 0; index < 21; index += 1) await fixture.chat("What is the shipping fee?")
			const report = await service.createReport(fixture.input, fixture.actorId)
			const capture = conversation.captureAnalysisSourceInternal
			let batches = 0
			const intercept = spyOn(conversation, "captureAnalysisSourceInternal").mockImplementation((input, visit) =>
				capture(input, async (batch) => {
					await visit(batch)
					batches += 1
					const [state] = await sql`SELECT snapshot_ready FROM analysis_report WHERE id=${report.id}`
					expect(state?.snapshot_ready).toBe(false)
					if (batches !== 1) return
					if (outcome === "cancel") await service.cancelReport(report.id, fixture.actorId)
					if (outcome === "fail") throw new Error("Source capture interrupted")
				}),
			)
			try {
				await service.processNextReportInternal()
			} finally {
				intercept.mockRestore()
			}
			const complete = outcome === "complete"
			expect(batches).toBeGreaterThan(0)
			const [state] = await sql`SELECT snapshot_ready, cutoff FROM analysis_report WHERE id=${report.id}`
			expect(state?.snapshot_ready).toBe(complete)
			expect(state?.cutoff === null).toBe(!complete)
			expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
				status: { complete: "ready", cancel: "cancelled", fail: "failed" }[outcome],
				retryable: false,
			})
			expect((await service.listItems(report.id, "question", 1, fixture.actorId)).items).toMatchObject(
				complete ? [{ chatCount: 21 }] : [],
			)
			expect((await sql`SELECT id FROM analysis_source WHERE report_id=${report.id}`).length > 0).toBe(complete)
			expect((await sql`SELECT id FROM analysis_source_message`).length > 0).toBe(complete)
			expect((await sql`SELECT id FROM usage_record WHERE purpose = 'analysis'`).length > 0).toBe(complete)
			await expect(service.retryReport(report.id, crypto.randomUUID(), fixture.actorId)).rejects.toMatchObject({
				problemCode: "analysis-not-retryable",
			})
		},
		15_000,
	)
	it("fails interrupted source capture rather than assembling a different snapshot", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await sql`UPDATE analysis_report SET status='running',lease_token=${crypto.randomUUID()} WHERE id=${report.id}`
		await sql`INSERT INTO analysis_source(id,report_id,conversation_id,reference_id,fingerprint)
			SELECT gen_random_uuid()::text,${report.id},id,reference_id,'interrupted' FROM conversation WHERE agent_id=${fixture.createdAgent.id}`
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			error: "snapshot_failed",
			retryable: false,
		})
		expect(await sql`SELECT id FROM analysis_source WHERE report_id=${report.id}`).toHaveLength(0)
		await expect(service.retryReport(report.id, crypto.randomUUID(), fixture.actorId)).rejects.toMatchObject({
			problemCode: "analysis-not-retryable",
		})
	})
	it("annotates the create request wide event with the created report id", async () => {
		const fixture = await setup()
		const { token } = await identity.createSession(await testAdminId())
		const logged = spyOn(stdoutWideEventLog, "write").mockImplementation(() => undefined)
		try {
			const response = await app.request(
				apiPath("POST", "/agents/:agentId/reports", { agentId: fixture.createdAgent.id }),
				{
					method: "POST",
					headers: { Cookie: `${identity.SESSION_COOKIE}=${token}`, "Content-Type": "application/json" },
					body: JSON.stringify({ period: "30", language: "en", requestId: crypto.randomUUID() }),
				},
			)
			expect(response.status).toBe(200)
			const { report } = (await response.json()) as { report: { id: string } }
			expect(logged).toHaveBeenCalledTimes(1)
			expect(logged.mock.calls[0]?.[0]).toMatchObject({
				"http.route": apiRoute("POST", "/agents/:agentId/reports"),
				"agent.id": fixture.createdAgent.id,
				"analysis.report.id": report.id,
			})
		} finally {
			logged.mockRestore()
		}
	})
	it("publishes an incomplete report when one need embedding fails", async () => {
		const fixture = await setup()
		await fixture.chat("How much does shipping cost?")
		await fixture.chat("What is the shipping fee?")
		await fixture.chat("Please add accessible invoices.")
		fixture.external.embeddingFailures.add("Add accessible invoices")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "incomplete",
			revision: 1,
			retryable: true,
		})
		const questions = await service.listItems(report.id, "question", 1, fixture.actorId)
		expect(questions.items).toMatchObject([{ title: "What does shipping cost?", chatCount: 2 }])
	})
	it("emits one safe run event with outcome, stage, timing, and conversation counts", async () => {
		const fixture = await setup()
		await fixture.chat("How much does shipping cost?", "Delivery takes 2 days.")
		await fixture.chat("Broken private question?")
		fixture.external.failures.add("Broken private question?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		const logged = spyOn(stdoutWideEventLog, "writeAnalysisRun").mockImplementation(() => undefined)
		try {
			await service.processNextReportInternal()
			expect(logged).toHaveBeenCalledTimes(1)
			const event = logged.mock.calls[0]?.[0]
			expect(event).toMatchObject({
				"analysis.report.id": report.id,
				"agent.id": fixture.createdAgent.id,
				"analysis.outcome": "incomplete",
				"analysis.stage": "finished",
				"error.code": "some_conversations_failed",
				"analysis.conversations.processed": 1,
				"analysis.conversations.failed": 1,
			})
			expect(event?.duration_ms).toBeGreaterThanOrEqual(0)
			expect(JSON.stringify(event)).not.toContain("Broken private question?")
		} finally {
			logged.mockRestore()
		}
	})
	it("keeps transient model preparation failures retryable instead of configuration_changed", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		const prepare = spyOn(provider, "prepareBackgroundTextOperation").mockRejectedValue(
			new Error("Database unavailable"),
		)
		try {
			await service.processNextReportInternal()
		} finally {
			prepare.mockRestore()
		}
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			error: "processing_failed",
			retryable: true,
		})
		expect(await retryToReady(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
	})
	it("fails a report when configured models no longer match its captured identities", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await changeTextModel()
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			error: "configuration_changed",
			retryable: false,
		})
	})
	it("returns model resolution failures instead of reporting invalid configuration", async () => {
		const fixture = await setup()
		const prepare = spyOn(provider, "prepareBackgroundTextOperation").mockRejectedValue(
			new Error("Database unavailable"),
		)
		try {
			const error = await service
				.createReport({ ...fixture.input, requestId: crypto.randomUUID() }, fixture.actorId)
				.then(
					() => undefined,
					(cause: unknown) => cause,
				)
			expect(error).toBeInstanceOf(Error)
			expect(error).not.toMatchObject({ problemCode: "invalid-ai-provider-configuration" })
		} finally {
			prepare.mockRestore()
		}
	})
	it.each([
		{ reason: "content_filter", error: "content_filtered", retryable: false },
		{ reason: "unknown_reason", error: "provider_failed", retryable: true },
	])("labels a $reason finish separately from output limits", async ({ reason, error, retryable }) => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		fixture.external.setFinishReason(reason)
		const report = await service.createReport(fixture.input, fixture.actorId)
		await service.processNextReportInternal()
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			error,
			retryable,
		})
	})
	it("stops processing after a provider authentication failure", async () => {
		const fixture = await setup()
		for (const question of ["First question?", "Second question?", "Third question?"]) await fixture.chat(question)
		fixture.external.setResponseStatus(401)
		const report = await service.createReport(fixture.input, fixture.actorId)
		const logged = spyOn(stdoutWideEventLog, "writeAnalysisRun").mockImplementation(() => undefined)
		try {
			await service.processNextReportInternal()
			expect(logged.mock.calls[0]?.[0]).toMatchObject({
				"analysis.outcome": "failed",
				"analysis.stage": "extraction",
				"error.code": "provider_failed",
				"error.type": "ProviderRequestError",
			})
		} finally {
			logged.mockRestore()
		}
		expect(await service.getReport(report.id, fixture.actorId)).toMatchObject({
			status: "failed",
			error: "provider_failed",
			retryable: false,
		})
		expect(fixture.external.extractions.length).toBeGreaterThan(0)
		expect(fixture.external.extractions.length).toBeLessThanOrEqual(2)
	})
	it("fails a report when workers repeatedly lose ownership and succeeds after manual retry", async () => {
		const fixture = await setup()
		await fixture.chat("What is the shipping fee?")
		const report = await service.createReport(fixture.input, fixture.actorId)
		await sql`UPDATE analysis_report SET snapshot_ready=true WHERE id=${report.id}`
		await sql`INSERT INTO analysis_source(id,report_id,conversation_id,reference_id,fingerprint)
			SELECT gen_random_uuid()::text,${report.id},id,reference_id,'lost-ownership' FROM conversation
			WHERE agent_id=${fixture.createdAgent.id}`
		const loseOwnership = spyOn(analysisRepository, "setStage").mockRejectedValue(new StaleAnalysisWorkerError())
		let current: Awaited<ReturnType<typeof service.getReport>> | undefined
		try {
			for (let claim = 0; claim < 20; claim++) {
				await service.processNextReportInternal()
				current = await service.getReport(report.id, fixture.actorId)
				if (current.status === "failed") break
			}
		} finally {
			loseOwnership.mockRestore()
		}
		expect(current).toMatchObject({ status: "failed", error: "processing_failed", retryable: true })
		expect(await retryToReady(report.id, fixture.actorId)).toMatchObject({ status: "ready", revision: 1 })
	})
})
