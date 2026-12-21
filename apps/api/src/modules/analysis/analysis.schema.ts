import type { SupportedLanguage } from "@talqo/shared"

import { embeddingVector } from "@/db/vector.ts"
import { agent } from "@/modules/agent/agent.schema.ts"
import { conversation, message } from "@/modules/conversation/conversation.schema.ts"
import { user } from "@/modules/identity/identity.schema.ts"
import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"

import type { AnalysisPeriod, FindingCategory, ItemKind, ReportStage, ReportStatus } from "./analysis.types.ts"

export const analysisReport = pgTable(
	"analysis_report",
	{
		id: text("id").primaryKey(),
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		creatorId: text("creator_id").references(() => user.id, { onDelete: "set null" }),
		language: text("language").$type<SupportedLanguage>().notNull(),
		period: text("period").$type<AnalysisPeriod>().notNull(),
		from: timestamp("from_at", { withTimezone: true, mode: "date" }),
		until: timestamp("until_at", { withTimezone: true, mode: "date" }).notNull(),
		cutoff: timestamp("cutoff", { withTimezone: true, mode: "date" }),
		status: text("status").$type<ReportStatus>().notNull().default("queued"),
		stage: text("stage").$type<ReportStage>().notNull().default("snapshot"),
		snapshotReady: boolean("snapshot_ready").notNull().default(false),
		extractionKey: text("extraction_key").notNull(),
		textKey: text("text_key").notNull(),
		embeddingKey: text("embedding_key").notNull(),
		pipelineVersion: integer("pipeline_version").notNull(),
		leaseToken: text("lease_token"),
		attempts: integer("attempts").notNull().default(0),
		revision: integer("revision").notNull().default(0),
		error: text("error"),
		retryable: boolean("retryable").notNull().default(false),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
		finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
	},
	(table) => [
		index("analysis_report_agent_period_idx").on(table.agentId, table.period, table.createdAt),
		index("analysis_report_status_idx").on(table.status),
		index("analysis_report_creator_idx").on(table.creatorId),
	],
)

export const analysisSubmission = pgTable(
	"analysis_submission",
	{
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		requestId: text("request_id").notNull(),
		reportId: text("report_id")
			.notNull()
			.references(() => analysisReport.id, { onDelete: "cascade" }),
		action: text("action").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.agentId, table.requestId] }),
		index("analysis_submission_report_idx").on(table.reportId),
	],
)

export const analysisSource = pgTable(
	"analysis_source",
	{
		id: text("id").primaryKey(),
		reportId: text("report_id")
			.notNull()
			.references(() => analysisReport.id, { onDelete: "cascade" }),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		referenceId: text("reference_id").notNull(),
		fingerprint: text("fingerprint").notNull(),
		status: text("status").notNull().default("pending"),
		error: text("error"),
		retryable: boolean("retryable").notNull().default(true),
	},
	(table) => [
		uniqueIndex("analysis_source_report_conversation_idx").on(table.reportId, table.conversationId),
		index("analysis_source_conversation_idx").on(table.conversationId),
	],
)

export const analysisSourceMessage = pgTable(
	"analysis_source_message",
	{
		id: text("id").primaryKey(),
		sourceId: text("source_id")
			.notNull()
			.references(() => analysisSource.id, { onDelete: "cascade" }),
		messageId: text("message_id")
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		position: integer("position").notNull(),
		role: text("role").$type<"user" | "assistant">().notNull(),
		outcome: text("outcome")
			.$type<"completed" | "cancelled" | "failed" | "blocked" | "interrupted" | "streaming">()
			.notNull(),
		text: text("text").notNull(),
	},
	(table) => [
		uniqueIndex("analysis_source_message_position_idx").on(table.sourceId, table.position),
		index("analysis_source_message_original_idx").on(table.messageId),
	],
)

export const analysisExtraction = pgTable(
	"analysis_extraction",
	{
		id: text("id").primaryKey(),
		sourceId: text("source_id")
			.notNull()
			.references(() => analysisSource.id, { onDelete: "cascade" }),
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		key: text("key").notNull(),
	},
	(table) => [
		uniqueIndex("analysis_extraction_cache_idx").on(table.agentId, table.conversationId, table.key),
		index("analysis_extraction_source_idx").on(table.sourceId),
		index("analysis_extraction_conversation_idx").on(table.conversationId),
	],
)

export const analysisSourceExtraction = pgTable(
	"analysis_source_extraction",
	{
		sourceId: text("source_id")
			.primaryKey()
			.references(() => analysisSource.id, { onDelete: "cascade" }),
		extractionId: text("extraction_id")
			.notNull()
			.references(() => analysisExtraction.id, { onDelete: "cascade" }),
	},
	(table) => [index("analysis_source_extraction_extraction_idx").on(table.extractionId)],
)

export const analysisExtractedItem = pgTable(
	"analysis_extracted_item",
	{
		id: text("id").primaryKey(),
		extractionId: text("extraction_id")
			.notNull()
			.references(() => analysisExtraction.id, { onDelete: "cascade" }),
		localId: text("local_id").notNull(),
		kind: text("kind").$type<ItemKind>().notNull(),
		category: text("category").$type<FindingCategory>(),
		text: text("text").notNull(),
		advice: text("advice").notNull().default(""),
	},
	(table) => [uniqueIndex("analysis_extracted_item_local_idx").on(table.extractionId, table.kind, table.localId)],
)

export const analysisObservationNeed = pgTable(
	"analysis_observation_need",
	{
		observationId: text("observation_id")
			.notNull()
			.references(() => analysisExtractedItem.id, { onDelete: "cascade" }),
		needId: text("need_id")
			.notNull()
			.references(() => analysisExtractedItem.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.observationId, table.needId] }),
		index("analysis_observation_need_need_idx").on(table.needId),
	],
)

export const analysisExtractedEvidence = pgTable(
	"analysis_extracted_evidence",
	{
		id: text("id").primaryKey(),
		itemId: text("item_id")
			.notNull()
			.references(() => analysisExtractedItem.id, { onDelete: "cascade" }),
		sourceMessageId: text("source_message_id")
			.notNull()
			.references(() => analysisSourceMessage.id, { onDelete: "cascade" }),
		quote: text("quote").notNull(),
	},
	(table) => [
		index("analysis_extracted_evidence_item_idx").on(table.itemId),
		index("analysis_extracted_evidence_source_message_idx").on(table.sourceMessageId),
	],
)

export const analysisEmbedding = pgTable(
	"analysis_embedding",
	{
		id: text("id").primaryKey(),
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		key: text("key").notNull(),
		dimensions: integer("dimensions").notNull(),
		vector: embeddingVector("vector").notNull(),
	},
	(table) => [uniqueIndex("analysis_embedding_cache_idx").on(table.agentId, table.key)],
)

export const analysisItemEmbedding = pgTable(
	"analysis_item_embedding",
	{
		reportId: text("report_id")
			.notNull()
			.references(() => analysisReport.id, { onDelete: "cascade" }),
		itemId: text("item_id")
			.notNull()
			.references(() => analysisExtractedItem.id, { onDelete: "cascade" }),
		embeddingId: text("embedding_id")
			.notNull()
			.references(() => analysisEmbedding.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.reportId, table.itemId] }),
		index("analysis_item_embedding_item_idx").on(table.itemId),
		index("analysis_item_embedding_embedding_idx").on(table.embeddingId),
	],
)

export const analysisReportItem = pgTable(
	"analysis_report_item",
	{
		id: text("id").primaryKey(),
		reportId: text("report_id")
			.notNull()
			.references(() => analysisReport.id, { onDelete: "cascade" }),
		revision: integer("revision").notNull(),
		kind: text("kind").$type<ItemKind>().notNull(),
		category: text("category").$type<FindingCategory>(),
		title: text("title").notNull(),
		explanation: text("explanation").notNull(),
		advice: text("advice").notNull(),
	},
	(table) => [index("analysis_report_item_revision_idx").on(table.reportId, table.revision, table.kind)],
)

export const analysisReportItemSource = pgTable(
	"analysis_report_item_source",
	{
		itemId: text("item_id")
			.notNull()
			.references(() => analysisReportItem.id, { onDelete: "cascade" }),
		extractedItemId: text("extracted_item_id")
			.notNull()
			.references(() => analysisExtractedItem.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.itemId, table.extractedItemId] }),
		index("analysis_report_item_source_extracted_idx").on(table.extractedItemId),
	],
)
