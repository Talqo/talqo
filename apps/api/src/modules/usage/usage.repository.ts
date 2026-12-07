import { db } from "@/db/client.ts"
import { and, eq, gte, inArray, sql } from "drizzle-orm"

import { analysisUsageRecord, usageRecord } from "./usage.schema.ts"

export type UsageRecord = typeof usageRecord.$inferInsert
type AnalysisUsageRecord = typeof analysisUsageRecord.$inferInsert

export async function recordAnalysisUsage(value: AnalysisUsageRecord): Promise<void> {
	await db
		.insert(analysisUsageRecord)
		.values(value)
		.onConflictDoUpdate({
			target: analysisUsageRecord.id,
			set: {
				outcome: value.outcome,
				inputTokens: value.inputTokens,
				outputTokens: value.outputTokens,
				source: value.source,
			},
			setWhere: eq(analysisUsageRecord.outcome, "running"),
		})
}
class UsageConflictError extends Error {}

type StoredUsage = typeof usageRecord.$inferSelect

function sameUsageSource(existing: StoredUsage, value: UsageRecord): boolean {
	return (
		existing.agentId === value.agentId &&
		existing.conversationId === value.conversationId &&
		existing.provider === value.provider &&
		existing.model === value.model &&
		existing.outcome === value.outcome
	)
}

function sameUsageTokens(existing: StoredUsage, value: UsageRecord): boolean {
	return existing.inputTokens === value.inputTokens && existing.outputTokens === value.outputTokens
}

function matchesPersistedUsage(existing: StoredUsage, value: UsageRecord): boolean {
	return sameUsageSource(existing, value) && sameUsageTokens(existing, value)
}

export async function recordUsage(value: UsageRecord): Promise<void> {
	const inserted = await db
		.insert(usageRecord)
		.values(value)
		.onConflictDoNothing({ target: usageRecord.generationAttemptId })
		.returning({ generationAttemptId: usageRecord.generationAttemptId })
	if (inserted.length === 1) return
	const [existing] = await db
		.select()
		.from(usageRecord)
		.where(eq(usageRecord.generationAttemptId, value.generationAttemptId))
		.limit(1)
	if (!existing || !matchesPersistedUsage(existing, value)) {
		throw new UsageConflictError("Generation attempt usage conflicts with its persisted finalization")
	}
}

type DailyUsageTotals = {
	date: string
	inputTokens: number
	outputTokens: number
}

type AgentDailyUsageTotals = DailyUsageTotals & {
	agentId: string
}

const usageDay = sql<string>`to_char(${usageRecord.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
const usageInputTokens = sql<number>`coalesce(sum(${usageRecord.inputTokens}), 0)::int`
const usageOutputTokens = sql<number>`coalesce(sum(${usageRecord.outputTokens}), 0)::int`

// Sparse per-agent daily series: days without activity have no row, the consumer zero-fills.
export async function getDailyUsageTotalsByAgent(
	since: Date,
	scope: ReadonlyArray<string> | "all",
): Promise<Array<AgentDailyUsageTotals>> {
	return db
		.select({
			agentId: usageRecord.agentId,
			date: usageDay,
			inputTokens: usageInputTokens,
			outputTokens: usageOutputTokens,
		})
		.from(usageRecord)
		.where(
			and(gte(usageRecord.createdAt, since), scope === "all" ? undefined : inArray(usageRecord.agentId, [...scope])),
		)
		.groupBy(usageRecord.agentId, usageDay)
		.orderBy(usageRecord.agentId, usageDay)
}
