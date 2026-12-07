import { agent } from "@/modules/agent/agent.schema.ts"
import { analysisReport } from "@/modules/analysis/analysis.schema.ts"
import { conversation, generationAttempt } from "@/modules/conversation/conversation.schema.ts"
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"

export const usageRecord = pgTable(
	"usage_record",
	{
		generationAttemptId: text("generation_attempt_id")
			.primaryKey()
			.references(() => generationAttempt.id, { onDelete: "cascade" }),
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		provider: text("provider").notNull(),
		model: text("model").notNull(),
		outcome: text("outcome").notNull(),
		inputTokens: integer("input_tokens").notNull(),
		outputTokens: integer("output_tokens").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [
		index("usage_record_agent_id_idx").on(table.agentId),
		index("usage_record_conversation_id_idx").on(table.conversationId),
		// Backs the per-agent-day token aggregation filtered by the rolling window.
		index("usage_record_agent_id_created_at_idx").on(table.agentId, table.createdAt),
	],
)

export const analysisUsageRecord = pgTable(
	"analysis_usage_record",
	{
		id: text("id").primaryKey(),
		reportId: text("report_id")
			.notNull()
			.references(() => analysisReport.id, { onDelete: "cascade" }),
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		stage: text("stage").notNull(),
		provider: text("provider").notNull(),
		model: text("model").notNull(),
		outcome: text("outcome").notNull(),
		inputTokens: integer("input_tokens"),
		outputTokens: integer("output_tokens"),
		source: text("source").$type<"reported" | "estimated" | "unavailable">().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [index("analysis_usage_record_agent_idx").on(table.agentId)],
)
