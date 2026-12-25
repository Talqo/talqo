import { agent } from "@/modules/agent/agent.schema.ts"
import { analysisReport } from "@/modules/analysis/analysis.schema.ts"
import { conversation, generationAttempt } from "@/modules/conversation/conversation.schema.ts"
import { sql } from "drizzle-orm"
import { check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"

export const usageRecord = pgTable(
	"usage_record",
	{
		generationAttemptId: text("generation_attempt_id").references(() => generationAttempt.id, { onDelete: "cascade" }),
		id: text("id").primaryKey(),
		purpose: text("purpose").notNull(),
		agentId: text("agent_id").references(() => agent.id, { onDelete: "cascade" }),
		conversationId: text("conversation_id").references(() => conversation.id, { onDelete: "cascade" }),
		reportId: text("report_id").references(() => analysisReport.id, { onDelete: "cascade" }),
		stage: text("stage"),
		provider: text("provider").notNull(),
		model: text("model").notNull(),
		outcome: text("outcome").notNull(),
		inputTokens: integer("input_tokens"),
		outputTokens: integer("output_tokens"),
		source: text("source").$type<"reported" | "estimated" | "unavailable">().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [
		check(
			"usage_record_attribution_check",
			sql`(
				(${table.purpose} = 'chat' AND ${table.agentId} IS NOT NULL AND ${table.conversationId} IS NOT NULL AND ${table.generationAttemptId} IS NOT NULL AND ${table.reportId} IS NULL AND ${table.stage} IS NULL)
				OR (${table.purpose} = 'analysis' AND ${table.agentId} IS NOT NULL AND ${table.reportId} IS NOT NULL AND ${table.stage} IS NOT NULL AND ${table.conversationId} IS NULL AND ${table.generationAttemptId} IS NULL)
				OR (${table.purpose} = 'knowledge-base' AND ${table.agentId} IS NOT NULL AND ${table.stage} IN ('ingestion', 'retrieval') AND ${table.stage} IS NOT NULL AND ${table.reportId} IS NULL AND ${table.conversationId} IS NULL AND ${table.generationAttemptId} IS NULL)
				OR (${table.purpose} = 'configuration' AND ${table.agentId} IS NULL AND ${table.stage} IS NULL AND ${table.reportId} IS NULL AND ${table.conversationId} IS NULL AND ${table.generationAttemptId} IS NULL)
			)`,
		),
		index("usage_record_agent_id_idx").on(table.agentId),
		index("usage_record_conversation_id_idx").on(table.conversationId),
		index("usage_record_generation_attempt_id_idx").on(table.generationAttemptId),
		index("usage_record_report_id_idx").on(table.reportId),
		// Backs the per-agent-day token aggregation filtered by the rolling window.
		index("usage_record_agent_id_created_at_idx").on(table.agentId, table.createdAt),
	],
)
