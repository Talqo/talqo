import { db } from "@/db/client.ts"
import { and, eq, gte, inArray, sql } from "drizzle-orm"

import { usageRecord } from "./usage.schema.ts"

type UsageRecord = typeof usageRecord.$inferInsert

export async function startUsage(value: UsageRecord): Promise<void> {
	await db.insert(usageRecord).values(value)
}
export async function finishUsage(
	id: string,
	value: Pick<UsageRecord, "outcome" | "inputTokens" | "outputTokens" | "source">,
): Promise<void> {
	await db
		.update(usageRecord)
		.set(value)
		.where(and(eq(usageRecord.id, id), eq(usageRecord.outcome, "running")))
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
			agentId: sql<string>`${usageRecord.agentId}`,
			date: usageDay,
			inputTokens: usageInputTokens,
			outputTokens: usageOutputTokens,
		})
		.from(usageRecord)
		.where(
			and(
				gte(usageRecord.createdAt, since),
				sql`${usageRecord.agentId} IS NOT NULL`,
				scope === "all" ? undefined : inArray(usageRecord.agentId, [...scope]),
			),
		)
		.groupBy(usageRecord.agentId, usageDay)
		.orderBy(usageRecord.agentId, usageDay)
}
