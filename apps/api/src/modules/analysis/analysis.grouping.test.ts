import { describe, expect, it } from "bun:test"
import { z } from "zod"

import type { SourceItem } from "./analysis.types.ts"

import { InvalidExtractionError } from "./analysis.extraction.ts"
import { type GenerateAnalysis, groupQuestions, synthesizeFindings } from "./analysis.grouping.ts"

function need(id: string, text = "Delivery time"): SourceItem {
	return {
		id,
		text,
		conversationId: `chat-${id}`,
		advice: "",
		category: null,
		evidence: [{ messageId: `message-${id}`, quote: "When will it arrive?" }],
	}
}
const itemInput = z.object({ items: z.array(z.object({ id: z.string(), text: z.string() })) })
const pairInput = z.object({ pairs: z.array(z.object({ first: z.string(), second: z.string() })) })
const valid: GenerateAnalysis = async (prompt, input) => {
	if (prompt.startsWith("Decide which")) return JSON.stringify({ equivalentPairs: pairInput.parse(input).pairs })
	const { items } = itemInput.parse(input)
	return JSON.stringify({
		groups: [
			{
				title: "Delivery time",
				explanation: "Delivery timing questions.",
				advice: "",
				sourceIds: items.map((item) => item.id),
			},
		],
	})
}
describe("analysis grouping", () => {
	it("verifies neighboring needs without merging weak, unknown, or self edges", async () => {
		const needs = [need("first"), need("second"), need("address", "Change a delivery address")]
		const groups = await groupQuestions({
			needs,
			embeddings: needs.map((item) => ({ itemId: item.id, embeddingId: item.id })),
			edges: async (add) => {
				add("first", "second", 0.9)
				add("second", "first", 0.9)
				add("first", "first", 1)
				add("first", "missing", 0.9)
				add("missing", "first", 0.9)
				add("first", "address", 0.2)
			},
			language: "en",
			generate: async (prompt, input, stage) => {
				if (prompt.startsWith("Decide which")) return valid(prompt, input, stage)
				return JSON.stringify({
					groups: itemInput.parse(input).items.map((item) => ({
						title: item.text,
						explanation: item.text,
						advice: "",
						sourceIds: [item.id],
					})),
				})
			},
		})
		expect(new Set(groups.map((group) => group.sourceIds.toSorted().join(",")))).toEqual(
			new Set(["address", "first,second"]),
		)
	})
	it("only combines findings with the same badge and related customer needs", async () => {
		const observations = [
			{ ...need("one"), category: "no_answer" as const },
			{ ...need("two"), category: "no_answer" as const },
			{ ...need("request"), category: "customer_request" as const },
		]
		const findings = await synthesizeFindings({
			observations,
			questions: [
				{
					kind: "question",
					category: null,
					title: "Shipping",
					explanation: "Shipping cost",
					advice: "",
					sourceIds: ["shipping"],
				},
			],
			relations: [
				{ observationId: "one", needId: "shipping" },
				{ observationId: "one", needId: "unprocessed" },
				{ observationId: "two", needId: "shipping" },
				{ observationId: "request", needId: "shipping" },
			],
			generate: valid,
			language: "en",
		})
		expect(findings).toHaveLength(2)
		expect(findings.find((item) => item.category === "no_answer")?.sourceIds).toEqual(["one", "two"])
		expect(findings.find((item) => item.category === "customer_request")?.sourceIds).toEqual(["request"])
	})
	it("merges equivalent findings across different question associations with bounded verification", async () => {
		const observations = Array.from({ length: 81 }, (_, index) => ({
			...need(
				`observation-${index}`,
				index === 0 || index === 80 ? "Accessible invoices requested" : `Request ${index}`,
			),
			category: "customer_request" as const,
		}))
		const pairsSchema = z.object({
			pairs: z.array(
				z.object({
					first: z.string(),
					second: z.string(),
					a: z.object({ title: z.string() }),
					b: z.object({ title: z.string() }),
				}),
			),
		})
		let comparisons = 0
		let maxPairs = 0
		let maxItems = 0
		const findings = await synthesizeFindings({
			observations,
			questions: ["invoices", "downloads", "email"].map((id) => ({
				kind: "question",
				category: null,
				title: id,
				explanation: id,
				advice: "",
				sourceIds: [id],
			})),
			relations: [
				...observations.slice(0, 80).map(({ id }) => ({ observationId: id, needId: "invoices" })),
				{ observationId: "observation-80", needId: "downloads" },
				{ observationId: "observation-80", needId: "email" },
			],
			language: "en",
			generate: async (prompt, input) => {
				if (prompt.startsWith("Decide which")) {
					const { pairs } = pairsSchema.parse(input)
					maxPairs = Math.max(maxPairs, pairs.length)
					comparisons += pairs.length
					return JSON.stringify({
						equivalentPairs: pairs
							.filter(({ a, b }) => a.title === b.title)
							.map(({ first, second }) => ({ first, second })),
					})
				}
				const { items } = itemInput.parse(input)
				maxItems = Math.max(maxItems, items.length)
				return JSON.stringify({
					groups: items.map(({ id, text }) => ({
						title: text,
						explanation: text,
						advice: "",
						sourceIds: [id],
					})),
				})
			},
		})
		expect(findings.find(({ title }) => title === "Accessible invoices requested")?.sourceIds.toSorted()).toEqual([
			"observation-0",
			"observation-80",
		])
		expect(findings).toHaveLength(80)
		expect(findings.flatMap(({ sourceIds }) => sourceIds).toSorted()).toEqual(
			observations.map(({ id }) => id).toSorted(),
		)
		expect(maxPairs).toBeLessThanOrEqual(20)
		expect(maxItems).toBeLessThanOrEqual(40)
		expect(comparisons).toBeLessThanOrEqual(observations.length * 2)
	})
	it("retains isolated needs and collapses identical embeddings without losing source membership", async () => {
		const groups = await groupQuestions({
			needs: [need("first"), need("second"), need("rare", "Rare customer need")],
			embeddings: [
				{ itemId: "first", embeddingId: "same" },
				{ itemId: "second", embeddingId: "same" },
				{ itemId: "rare", embeddingId: "isolated" },
			],
			edges: async () => {},
			generate: valid,
			language: "en",
		})
		expect(groups).toHaveLength(2)
		expect(new Set(groups.flatMap((group) => group.sourceIds))).toEqual(new Set(["first", "second", "rare"]))
	})
	it("processes oversized communities in bounded batches and merges equivalent results without dropping needs", async () => {
		const needs = Array.from({ length: 81 }, (_, index) => need(`need-${index}`))
		let maxItems = 0
		const groups = await groupQuestions({
			needs,
			embeddings: needs.map((item) => ({ itemId: item.id, embeddingId: "same" })),
			edges: async () => {},
			language: "en",
			generate: async (prompt, input, stage) => {
				if (prompt.startsWith("Group equivalent")) {
					maxItems = Math.max(maxItems, itemInput.parse(input).items.length)
				}
				return valid(prompt, input, stage)
			},
		})
		expect(maxItems).toBeLessThanOrEqual(40)
		expect(groups).toHaveLength(1)
		expect(groups[0]?.sourceIds).toHaveLength(81)
		expect(new Set(groups.flatMap((group) => group.sourceIds))).toEqual(new Set(needs.map((item) => item.id)))
	})
	it("rejects omitted or invented membership after a bounded output retry", async () => {
		let calls = 0
		await expect(
			groupQuestions({
				needs: [need("actual")],
				embeddings: [{ itemId: "actual", embeddingId: "one" }],
				edges: async () => {},
				language: "en",
				generate: async () => {
					calls += 1
					return JSON.stringify({
						groups: [
							{ title: "Wrong membership", explanation: "Not supported.", advice: "", sourceIds: ["another-report"] },
						],
					})
				},
			}),
		).rejects.toBeInstanceOf(InvalidExtractionError)
		expect(calls).toBe(2)
	})
	it("keeps a rare observation even without a popular question group", async () => {
		const observation = { ...need("request"), category: "customer_request" as const }
		const findings = await synthesizeFindings({
			observations: [observation],
			questions: [],
			relations: [],
			generate: valid,
			language: "en",
		})
		expect(findings).toMatchObject([{ kind: "finding", category: "customer_request", sourceIds: ["request"] }])
	})
})
