CREATE TABLE "analysis_embedding" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"key" text NOT NULL,
	"dimensions" integer NOT NULL,
	"vector" vector NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_extracted_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"source_message_id" text NOT NULL,
	"quote" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_extracted_item" (
	"id" text PRIMARY KEY NOT NULL,
	"extraction_id" text NOT NULL,
	"local_id" text NOT NULL,
	"kind" text NOT NULL,
	"category" text,
	"text" text NOT NULL,
	"advice" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_extraction" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_item_embedding" (
	"report_id" text NOT NULL,
	"item_id" text NOT NULL,
	"embedding_id" text NOT NULL,
	CONSTRAINT "analysis_item_embedding_report_id_item_id_pk" PRIMARY KEY("report_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "analysis_observation_need" (
	"observation_id" text NOT NULL,
	"need_id" text NOT NULL,
	CONSTRAINT "analysis_observation_need_observation_id_need_id_pk" PRIMARY KEY("observation_id","need_id")
);
--> statement-breakpoint
CREATE TABLE "analysis_report" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"creator_id" text,
	"language" text NOT NULL,
	"period" text NOT NULL,
	"from_at" timestamp with time zone,
	"until_at" timestamp with time zone NOT NULL,
	"cutoff" timestamp with time zone,
	"status" text DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'snapshot' NOT NULL,
	"snapshot_ready" boolean DEFAULT false NOT NULL,
	"extraction_key" text NOT NULL,
	"text_key" text NOT NULL,
	"embedding_key" text NOT NULL,
	"pipeline_version" integer NOT NULL,
	"lease_token" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"error" text,
	"retryable" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "analysis_report_item" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"category" text,
	"title" text NOT NULL,
	"explanation" text NOT NULL,
	"advice" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_report_item_source" (
	"item_id" text NOT NULL,
	"extracted_item_id" text NOT NULL,
	CONSTRAINT "analysis_report_item_source_item_id_extracted_item_id_pk" PRIMARY KEY("item_id","extracted_item_id")
);
--> statement-breakpoint
CREATE TABLE "analysis_source" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"reference_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"retryable" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_source_extraction" (
	"source_id" text PRIMARY KEY NOT NULL,
	"extraction_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_source_message" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"message_id" text NOT NULL,
	"position" integer NOT NULL,
	"role" text NOT NULL,
	"outcome" text NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_submission" (
	"agent_id" text NOT NULL,
	"request_id" text NOT NULL,
	"report_id" text NOT NULL,
	"action" text NOT NULL,
	CONSTRAINT "analysis_submission_agent_id_request_id_pk" PRIMARY KEY("agent_id","request_id")
);
--> statement-breakpoint
ALTER TABLE "generation_attempt" DROP CONSTRAINT "generation_attempt_usage_candidate_pair_check";--> statement-breakpoint
DROP INDEX "generation_attempt_usage_pending_idx";--> statement-breakpoint
ALTER TABLE "usage_record" DROP CONSTRAINT "usage_record_pkey";--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "generation_attempt_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "agent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "conversation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "input_tokens" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "output_tokens" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "id" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "report_id" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "usage_record" ADD COLUMN "source" text;--> statement-breakpoint
-- Historical chat rows did not distinguish reported counts from estimates.
UPDATE "usage_record" SET "id" = "generation_attempt_id", "purpose" = 'chat', "source" = 'estimated';--> statement-breakpoint
INSERT INTO "usage_record" ("id", "purpose", "source", "generation_attempt_id", "agent_id", "conversation_id", "provider", "model", "outcome", "input_tokens", "output_tokens", "created_at")
SELECT ga."id", 'chat',
	CASE WHEN ga."usage_input_tokens" IS NULL THEN 'unavailable' ELSE 'estimated' END,
	ga."id", c."agent_id", ga."conversation_id",
	coalesce(ga."provider", 'unknown'), coalesce(ga."model", 'unknown'), ga."final_outcome"::text,
	ga."usage_input_tokens", ga."usage_output_tokens", ga."updated_at"
FROM "generation_attempt" ga
JOIN "conversation" c ON c."id" = ga."conversation_id"
WHERE ga."provider_invoked" AND ga."final_outcome" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "usage_record" ur WHERE ur."generation_attempt_id" = ga."id");--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "purpose" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_record" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "analysis_embedding" ADD CONSTRAINT "analysis_embedding_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extracted_evidence" ADD CONSTRAINT "analysis_extracted_evidence_item_id_analysis_extracted_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."analysis_extracted_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extracted_evidence" ADD CONSTRAINT "analysis_extracted_evidence_source_message_id_analysis_source_message_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."analysis_source_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extracted_item" ADD CONSTRAINT "analysis_extracted_item_extraction_id_analysis_extraction_id_fk" FOREIGN KEY ("extraction_id") REFERENCES "public"."analysis_extraction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extraction" ADD CONSTRAINT "analysis_extraction_source_id_analysis_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."analysis_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extraction" ADD CONSTRAINT "analysis_extraction_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_extraction" ADD CONSTRAINT "analysis_extraction_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_item_embedding" ADD CONSTRAINT "analysis_item_embedding_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_item_embedding" ADD CONSTRAINT "analysis_item_embedding_item_id_analysis_extracted_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."analysis_extracted_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_item_embedding" ADD CONSTRAINT "analysis_item_embedding_embedding_id_analysis_embedding_id_fk" FOREIGN KEY ("embedding_id") REFERENCES "public"."analysis_embedding"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_observation_need" ADD CONSTRAINT "analysis_observation_need_observation_id_analysis_extracted_item_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."analysis_extracted_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_observation_need" ADD CONSTRAINT "analysis_observation_need_need_id_analysis_extracted_item_id_fk" FOREIGN KEY ("need_id") REFERENCES "public"."analysis_extracted_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_report" ADD CONSTRAINT "analysis_report_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_report" ADD CONSTRAINT "analysis_report_creator_id_user_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_report_item" ADD CONSTRAINT "analysis_report_item_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_report_item_source" ADD CONSTRAINT "analysis_report_item_source_item_id_analysis_report_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."analysis_report_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_report_item_source" ADD CONSTRAINT "analysis_report_item_source_extracted_item_id_analysis_extracted_item_id_fk" FOREIGN KEY ("extracted_item_id") REFERENCES "public"."analysis_extracted_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source" ADD CONSTRAINT "analysis_source_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source" ADD CONSTRAINT "analysis_source_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source_extraction" ADD CONSTRAINT "analysis_source_extraction_source_id_analysis_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."analysis_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source_extraction" ADD CONSTRAINT "analysis_source_extraction_extraction_id_analysis_extraction_id_fk" FOREIGN KEY ("extraction_id") REFERENCES "public"."analysis_extraction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source_message" ADD CONSTRAINT "analysis_source_message_source_id_analysis_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."analysis_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_source_message" ADD CONSTRAINT "analysis_source_message_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_submission" ADD CONSTRAINT "analysis_submission_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_submission" ADD CONSTRAINT "analysis_submission_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_embedding_cache_idx" ON "analysis_embedding" USING btree ("agent_id","key");--> statement-breakpoint
CREATE INDEX "analysis_extracted_evidence_item_idx" ON "analysis_extracted_evidence" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "analysis_extracted_evidence_source_message_idx" ON "analysis_extracted_evidence" USING btree ("source_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_extracted_item_local_idx" ON "analysis_extracted_item" USING btree ("extraction_id","kind","local_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_extraction_cache_idx" ON "analysis_extraction" USING btree ("agent_id","conversation_id","key");--> statement-breakpoint
CREATE INDEX "analysis_extraction_source_idx" ON "analysis_extraction" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "analysis_extraction_conversation_idx" ON "analysis_extraction" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "analysis_item_embedding_item_idx" ON "analysis_item_embedding" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "analysis_item_embedding_embedding_idx" ON "analysis_item_embedding" USING btree ("embedding_id");--> statement-breakpoint
CREATE INDEX "analysis_observation_need_need_idx" ON "analysis_observation_need" USING btree ("need_id");--> statement-breakpoint
CREATE INDEX "analysis_report_agent_period_idx" ON "analysis_report" USING btree ("agent_id","period","created_at");--> statement-breakpoint
CREATE INDEX "analysis_report_status_idx" ON "analysis_report" USING btree ("status");--> statement-breakpoint
CREATE INDEX "analysis_report_creator_idx" ON "analysis_report" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "analysis_report_item_revision_idx" ON "analysis_report_item" USING btree ("report_id","revision","kind");--> statement-breakpoint
CREATE INDEX "analysis_report_item_source_extracted_idx" ON "analysis_report_item_source" USING btree ("extracted_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_source_report_conversation_idx" ON "analysis_source" USING btree ("report_id","conversation_id");--> statement-breakpoint
CREATE INDEX "analysis_source_conversation_idx" ON "analysis_source" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "analysis_source_extraction_extraction_idx" ON "analysis_source_extraction" USING btree ("extraction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_source_message_position_idx" ON "analysis_source_message" USING btree ("source_id","position");--> statement-breakpoint
CREATE INDEX "analysis_source_message_original_idx" ON "analysis_source_message" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "analysis_submission_report_idx" ON "analysis_submission" USING btree ("report_id");--> statement-breakpoint
ALTER TABLE "usage_record" ADD CONSTRAINT "usage_record_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_record_generation_attempt_id_idx" ON "usage_record" USING btree ("generation_attempt_id");--> statement-breakpoint
CREATE INDEX "usage_record_report_id_idx" ON "usage_record" USING btree ("report_id");--> statement-breakpoint
ALTER TABLE "generation_attempt" DROP COLUMN "estimated_input_tokens";--> statement-breakpoint
ALTER TABLE "generation_attempt" DROP COLUMN "usage_input_tokens";--> statement-breakpoint
ALTER TABLE "generation_attempt" DROP COLUMN "usage_output_tokens";--> statement-breakpoint
ALTER TABLE "generation_attempt" DROP COLUMN "usage_recorded_at";--> statement-breakpoint
ALTER TABLE "role_agent_permission" DROP CONSTRAINT "role_agent_permission_catalog";--> statement-breakpoint
ALTER TABLE "role_agent_permission" ADD CONSTRAINT "role_agent_permission_catalog" CHECK ("role_agent_permission"."permission" in ('stats:read', 'conversations:read', 'analysis:run', 'agents:read', 'agents:manage', 'agents:delete'));--> statement-breakpoint
ALTER TABLE "usage_record" ADD CONSTRAINT "usage_record_attribution_check" CHECK ((
				("usage_record"."purpose" = 'chat' AND "usage_record"."agent_id" IS NOT NULL AND "usage_record"."conversation_id" IS NOT NULL AND "usage_record"."generation_attempt_id" IS NOT NULL AND "usage_record"."report_id" IS NULL AND "usage_record"."stage" IS NULL)
				OR ("usage_record"."purpose" = 'analysis' AND "usage_record"."agent_id" IS NOT NULL AND "usage_record"."report_id" IS NOT NULL AND "usage_record"."stage" IS NOT NULL AND "usage_record"."conversation_id" IS NULL AND "usage_record"."generation_attempt_id" IS NULL)
				OR ("usage_record"."purpose" = 'knowledge-base' AND "usage_record"."agent_id" IS NOT NULL AND "usage_record"."stage" IN ('ingestion', 'retrieval') AND "usage_record"."stage" IS NOT NULL AND "usage_record"."report_id" IS NULL AND "usage_record"."conversation_id" IS NULL AND "usage_record"."generation_attempt_id" IS NULL)
				OR ("usage_record"."purpose" = 'configuration' AND "usage_record"."agent_id" IS NULL AND "usage_record"."stage" IS NULL AND "usage_record"."report_id" IS NULL AND "usage_record"."conversation_id" IS NULL AND "usage_record"."generation_attempt_id" IS NULL)
			));
