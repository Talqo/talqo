CREATE TABLE "ai_provider_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"provider_id" text NOT NULL,
	"auth_mode" text NOT NULL,
	"settings" jsonb NOT NULL,
	"credentials" jsonb,
	"concurrency_limit" integer DEFAULT 10 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_provider_connections_limit_check" CHECK ("ai_provider_connections"."concurrency_limit" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ai_provider_selections" (
	"role" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"model_id" text NOT NULL,
	"reasoning_effort" text,
	CONSTRAINT "ai_provider_selections_role_check" CHECK ("ai_provider_selections"."role" in ('text', 'embedding', 'smallText')),
	CONSTRAINT "ai_provider_selections_embedding_effort_check" CHECK ("ai_provider_selections"."role" <> 'embedding' or "ai_provider_selections"."reasoning_effort" is null)
);
--> statement-breakpoint
CREATE TABLE "ai_provider_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ai_provider_settings_singleton_check" CHECK ("ai_provider_settings"."id" = 'singleton')
);
--> statement-breakpoint
INSERT INTO "ai_provider_connections" ("id", "name", "provider_id", "auth_mode", "settings", "created_at", "updated_at")
SELECT 'legacy-text', 'Text provider', text_config->>'providerId', text_config->>'authMode',
	text_config->'settings', created_at, updated_at FROM "ai_provider_config"
UNION ALL
SELECT 'legacy-embedding', 'Embedding provider', embedding_config->>'providerId', embedding_config->>'authMode',
	embedding_config->'settings', created_at, updated_at FROM "ai_provider_config"
WHERE embedding_config->>'credentialSource' <> 'text';
--> statement-breakpoint
INSERT INTO "ai_provider_settings" ("id", "revision")
SELECT id, revision FROM "ai_provider_config";
--> statement-breakpoint
INSERT INTO "ai_provider_selections" ("role", "connection_id", "model_id")
SELECT 'text', 'legacy-text', text_config->>'modelId' FROM "ai_provider_config"
UNION ALL
SELECT 'embedding', CASE WHEN embedding_config->>'credentialSource' = 'text' THEN 'legacy-text' ELSE 'legacy-embedding' END,
	embedding_config->>'modelId' FROM "ai_provider_config";
--> statement-breakpoint
DROP TABLE "ai_provider_config";--> statement-breakpoint
ALTER TABLE "ai_provider_selections" ADD CONSTRAINT "ai_provider_selections_connection_id_ai_provider_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_provider_connections"("id") ON DELETE restrict ON UPDATE no action;
