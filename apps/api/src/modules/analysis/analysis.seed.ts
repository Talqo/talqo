import type { AnalysisSourceBatch } from "@/modules/conversation/conversation.service.ts"

import { db } from "@/db/client.ts"
import { SEED_AGENT_ID as AGENT_ID } from "@/modules/agent/agent.seed.ts"
import { eq } from "drizzle-orm"

import type { FindingCategory } from "./analysis.types.ts"

import { snapshotFingerprint } from "./analysis.extraction.ts"
import * as schema from "./analysis.schema.ts"

const REPORT_ID = "dddddddd-0000-4000-8000-000000000001"
const MILLISECONDS_PER_DAY = 86_400_000
const PERIOD_DAYS = 30
const CUSTOMER_COUNT = 2
const MESSAGES_PER_TURN = 2
const UUID_NODE_DIGITS = 12
const KINDS = ["finding", "question"] as const
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Source = AnalysisSourceBatch["conversations"][number]
const ITEMS: Array<{
	category: FindingCategory
	questions: Array<string>
	questionTitle: string
	title: string
	explanation: string
	advice: string
}> = [
	{
		category: "no_answer",
		questions: ["How much does shipping cost?", "What is the shipping fee?"],
		questionTitle: "How much does shipping cost?",
		title: "Shipping prices are left unanswered",
		explanation:
			"Two customers asked about delivery charges. Both replies described delivery times without giving a price.",
		advice: "Check whether the knowledge base includes shipping charges and any free-delivery threshold.",
	},
	{
		category: "unclear_answer",
		questions: ["Can I return an opened mug?", "Are opened mugs eligible for returns?"],
		questionTitle: "Can I return an opened mug?",
		title: "Opened-product return eligibility is unclear",
		explanation:
			"The replies say returns depend on the circumstances but do not explain which conditions apply to opened mugs.",
		advice: "Clarify the return conditions for opened products in the published return policy.",
	},
	{
		category: "customer_request",
		questions: ["Please add downloadable invoices.", "Could you let me download my invoices?"],
		questionTitle: "Can I download my invoices?",
		title: "Customers want downloadable invoices",
		explanation:
			"Two customers requested invoice downloads. The agent acknowledged their requests without claiming the feature exists.",
		advice: "Review these requests when deciding whether to offer invoice downloads.",
	},
]

function reportItemId(index: number, offset: number) {
	return `eeeeeeee-0000-4000-800${offset}-${String(index).padStart(UUID_NODE_DIGITS, "0")}`
}

async function seedExtractionItems(tx: Transaction, source: Source, extractionId: string) {
	for (const [index, item] of ITEMS.entries()) {
		const position = source.messages.findIndex((message) => item.questions.includes(message.text))
		const evidence = source.messages.slice(position, position + MESSAGES_PER_TURN)
		if (position < 0 || evidence.length !== MESSAGES_PER_TURN) throw new Error("Missing analysis seed evidence")
		const needId = `${extractionId}:${index}:question`
		const observationId = `${extractionId}:${index}:finding`
		const extracted = [
			{ id: observationId, kind: "finding" as const, category: item.category, text: item.title, advice: item.advice },
			{ id: needId, kind: "question" as const, category: null, text: item.questionTitle, advice: "" },
		]
		for (const [offset, value] of extracted.entries()) {
			await tx.insert(schema.analysisExtractedItem).values({
				...value,
				extractionId,
				localId: `${index}:${value.kind}`,
			})
			await tx.insert(schema.analysisExtractedEvidence).values(
				evidence.map((message) => ({
					id: `${value.id}:${message.id}`,
					itemId: value.id,
					sourceMessageId: `seed-analysis-message:${message.id}`,
					quote: message.text,
				})),
			)
			await tx
				.insert(schema.analysisReportItemSource)
				.values({ itemId: reportItemId(index, offset), extractedItemId: value.id })
		}
		await tx.insert(schema.analysisObservationNeed).values({ observationId, needId })
	}
}

async function seedSource(tx: Transaction, source: Source) {
	const sourceId = `seed-analysis-source:${source.id}`
	const extractionId = `seed-analysis-extraction:${source.id}`
	await tx.insert(schema.analysisSource).values({
		id: sourceId,
		reportId: REPORT_ID,
		conversationId: source.id,
		referenceId: source.referenceId,
		fingerprint: snapshotFingerprint(source.messages),
		status: "done",
		retryable: false,
	})
	await tx.insert(schema.analysisSourceMessage).values(
		source.messages.map((message, position) => ({
			...message,
			id: `seed-analysis-message:${message.id}`,
			sourceId,
			messageId: message.id,
			position,
		})),
	)
	await tx.insert(schema.analysisExtraction).values({
		id: extractionId,
		sourceId,
		agentId: AGENT_ID,
		conversationId: source.id,
		key: "seed-analysis",
	})
	await tx.insert(schema.analysisSourceExtraction).values({ sourceId, extractionId })
	await seedExtractionItems(tx, source, extractionId)
}

export async function clear(): Promise<void> {
	await db.delete(schema.analysisReport).where(eq(schema.analysisReport.id, REPORT_ID))
}

export async function seed(captured: AnalysisSourceBatch): Promise<void> {
	const now = new Date()
	const sources = captured.conversations.filter((source) =>
		source.messages.some((message) => ITEMS.some((item) => item.questions.includes(message.text))),
	)
	if (sources.length !== CUSTOMER_COUNT) throw new Error("Analysis seed requires both customer conversations")
	const from = new Date(now.getTime() - (PERIOD_DAYS - 1) * MILLISECONDS_PER_DAY)
	from.setUTCHours(0, 0, 0, 0)
	await db.transaction(async (tx) => {
		await tx.delete(schema.analysisReport).where(eq(schema.analysisReport.id, REPORT_ID))
		await tx.insert(schema.analysisReport).values({
			id: REPORT_ID,
			agentId: AGENT_ID,
			language: "en",
			period: "30",
			from,
			until: now,
			cutoff: now,
			budget: sources.length,
			status: "ready",
			stage: "finished",
			snapshotReady: true,
			extractionKey: "seed-analysis",
			textKey: "seed-analysis",
			embeddingKey: "seed-analysis",
			pipelineVersion: 1,
			revision: 1,
			retryable: false,
			createdAt: now,
			finishedAt: now,
		})
		for (const [index, item] of ITEMS.entries())
			for (const [offset, kind] of KINDS.entries())
				await tx.insert(schema.analysisReportItem).values({
					id: reportItemId(index, offset),
					reportId: REPORT_ID,
					revision: 1,
					kind,
					category: kind === "finding" ? item.category : null,
					title: kind === "finding" ? item.title : item.questionTitle,
					explanation: item.explanation,
					advice: kind === "finding" ? item.advice : "",
				})
		for (const source of sources) await seedSource(tx, source)
	})
}
