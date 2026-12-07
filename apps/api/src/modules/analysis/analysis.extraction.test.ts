import { describe, expect, it } from "bun:test"

import type { AnalysisMessage, Extraction } from "./analysis.extraction.ts"

import { extractionInput, InvalidExtractionError, parseExtraction, snapshotFingerprint } from "./analysis.extraction.ts"

const snapshot: Array<AnalysisMessage> = [
	{ id: "user-1", role: "user", text: "How much does shipping cost?", outcome: "completed" },
	{ id: "assistant-1", role: "assistant", text: "Delivery takes 2 to 3 days.", outcome: "completed" },
]
type FixtureExtraction = {
	needs: [Extraction["needs"][number] & { evidence: [{ messageId: string; quote: string }] }]
	observations: [Extraction["observations"][number]]
}
function extracted(): FixtureExtraction {
	return {
		needs: [
			{ id: "n1", text: "What does shipping cost?", evidence: [{ messageId: "user-1", quote: "shipping cost" }] },
		],
		observations: [
			{
				id: "o1",
				category: "no_answer",
				text: "The reply gives a delivery time instead of the shipping cost.",
				advice: "Provide shipping prices.",
				needIds: ["n1"],
				evidence: [
					{ messageId: "user-1", quote: "How much does shipping cost?" },
					{ messageId: "assistant-1", quote: "Delivery takes 2 to 3 days." },
				],
			},
		],
	}
}

describe("analysis evidence validation", () => {
	it("accepts supported claims and empty results", () => {
		const result = extracted()
		expect(parseExtraction(JSON.stringify(result), snapshot)).toEqual(result)
		expect(parseExtraction('{"needs":[],"observations":[]}', snapshot)).toEqual({ needs: [], observations: [] })
	})
	it.each([
		{
			name: "message from another conversation",
			change: (value: FixtureExtraction) => {
				value.needs[0].evidence[0].messageId = "other-chat"
			},
		},
		{
			name: "fabricated quotation",
			change: (value: FixtureExtraction) => {
				value.needs[0].evidence[0].quote = "Free shipping"
			},
		},
		{
			name: "assistant suggestion as customer demand",
			change: (value: FixtureExtraction) => {
				value.needs[0].evidence = [{ messageId: "assistant-1", quote: "Delivery" }]
			},
		},
		{
			name: "duplicate need IDs",
			change: (value: FixtureExtraction) => {
				value.needs.push(structuredClone(value.needs[0]))
			},
		},
		{
			name: "unknown need membership",
			change: (value: FixtureExtraction) => {
				value.observations[0].needIds = ["unknown"]
			},
		},
		{
			name: "duplicate membership",
			change: (value: FixtureExtraction) => {
				value.observations[0].needIds = ["n1", "n1"]
			},
		},
		{
			name: "unsupported answer claim",
			change: (value: FixtureExtraction) => {
				value.observations[0].evidence = [{ messageId: "user-1", quote: "shipping cost" }]
			},
		},
	])("rejects $name without disclosing source text", ({ change }) => {
		const result = extracted()
		change(result)
		expect(() => parseExtraction(JSON.stringify(result), snapshot)).toThrow(InvalidExtractionError)
		try {
			parseExtraction(JSON.stringify(result), snapshot)
		} catch (error) {
			expect(String(error)).not.toContain("shipping")
		}
	})
	it("does not turn a stopped reply into an unanswered-question finding", () => {
		const stopped = snapshot.map((message) =>
			message.role === "assistant" ? { ...message, outcome: "cancelled" as const } : message,
		)
		expect(() => parseExtraction(JSON.stringify(extracted()), stopped)).toThrow(InvalidExtractionError)
	})
	it("retains a supported request independently of a stopped reply", () => {
		const messages: Array<AnalysisMessage> = [
			{ id: "u", role: "user", text: "Please add accessible invoices.", outcome: "completed" },
			{ id: "a", role: "assistant", text: "", outcome: "cancelled" },
		]
		const evidence = [{ messageId: "u", quote: "Please add accessible invoices." }]
		const value = {
			needs: [{ id: "n", text: "Add accessible invoices", evidence }],
			observations: [
				{
					id: "o",
					category: "customer_request",
					text: "Accessible invoice request",
					advice: "",
					needIds: ["n"],
					evidence,
				},
			],
		}
		expect(parseExtraction(JSON.stringify(value), messages).observations).toHaveLength(1)
	})
	it.each([
		"not JSON",
		'{"needs":[],"observations":[],"count":500}',
		'{"needs":[],"observations":[{"category":"chat_failed"}]}',
	])("rejects malformed or unsupported output", (value) =>
		expect(() => parseExtraction(value, snapshot)).toThrow(InvalidExtractionError),
	)
})

describe("analysis snapshot identity", () => {
	it("uses only the permitted message fields for input and reuse", () => {
		const withTools = snapshot.map((message) => ({
			...message,
			parts: [{ type: "dynamic-tool", input: "private tool payload" }],
		}))
		expect(extractionInput(withTools)).toBe(extractionInput(snapshot))
		expect(snapshotFingerprint(withTools)).toBe(snapshotFingerprint(snapshot))
		expect(extractionInput(withTools)).not.toContain("private tool payload")
	})
	it("invalidates reuse for text, ordering, and unfinished-outcome changes", () => {
		const original = snapshotFingerprint(snapshot)
		expect(snapshotFingerprint(snapshot.toReversed())).not.toBe(original)
		const changedText = structuredClone(snapshot)
		for (const message of changedText) message.text += "!"
		expect(snapshotFingerprint(changedText)).not.toBe(original)
		const changedOutcome = structuredClone(snapshot)
		for (const message of changedOutcome) message.outcome = "streaming"
		expect(snapshotFingerprint(changedOutcome)).not.toBe(original)
	})
})
