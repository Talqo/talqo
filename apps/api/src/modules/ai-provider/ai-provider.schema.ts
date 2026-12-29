import type { CredentialEnvelope } from "@/lib/credential-vault.ts"

import { jsonb } from "@/db/jsonb.ts"
import { sql } from "drizzle-orm"
import { check, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"

import type { AiProviderId, AuthMode } from "./ai-provider.registry.ts"

import { DEFAULT_CONCURRENCY_LIMIT } from "./ai-provider.registry.ts"

export const aiProviderConnections = pgTable(
	"ai_provider_connections",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		providerId: text("provider_id").$type<AiProviderId>().notNull(),
		authMode: text("auth_mode").$type<AuthMode>().notNull(),
		settings: jsonb("settings").$type<Record<string, string>>().notNull(),
		credentials: jsonb("credentials").$type<CredentialEnvelope>(),
		concurrencyLimit: integer("concurrency_limit").notNull().default(DEFAULT_CONCURRENCY_LIMIT),
		revision: integer("revision").notNull().default(1),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [check("ai_provider_connections_limit_check", sql`${table.concurrencyLimit} >= 0`)],
)

export const aiProviderSettings = pgTable(
	"ai_provider_settings",
	{
		id: text("id").primaryKey(),
		revision: integer("revision").notNull().default(0),
	},
	(table) => [check("ai_provider_settings_singleton_check", sql`${table.id} = 'singleton'`)],
)

export const aiProviderSelections = pgTable(
	"ai_provider_selections",
	{
		role: text("role").$type<"text" | "embedding" | "smallText">().primaryKey(),
		connectionId: text("connection_id")
			.notNull()
			.references(() => aiProviderConnections.id, { onDelete: "restrict" }),
		modelId: text("model_id").notNull(),
		reasoningEffort: text("reasoning_effort"),
	},
	(table) => [
		check("ai_provider_selections_role_check", sql`${table.role} in ('text', 'embedding', 'smallText')`),
		check(
			"ai_provider_selections_embedding_effort_check",
			sql`${table.role} <> 'embedding' or ${table.reasoningEffort} is null`,
		),
	],
)
