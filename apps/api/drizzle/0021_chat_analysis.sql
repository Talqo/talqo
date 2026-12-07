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
	"budget" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'snapshot' NOT NULL,
	"snapshot_ready" boolean DEFAULT false NOT NULL,
	"extraction_key" text NOT NULL,
	"text_key" text NOT NULL,
	"embedding_key" text NOT NULL,
	"pipeline_version" integer NOT NULL,
	"lease_token" text,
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
CREATE TABLE "analysis_usage_record" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"stage" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"outcome" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
ALTER TABLE "analysis_usage_record" ADD CONSTRAINT "analysis_usage_record_report_id_analysis_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."analysis_report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_usage_record" ADD CONSTRAINT "analysis_usage_record_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_embedding_cache_idx" ON "analysis_embedding" USING btree ("agent_id","key");--> statement-breakpoint
CREATE INDEX "analysis_extracted_evidence_item_idx" ON "analysis_extracted_evidence" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_extracted_item_local_idx" ON "analysis_extracted_item" USING btree ("extraction_id","kind","local_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_extraction_cache_idx" ON "analysis_extraction" USING btree ("agent_id","conversation_id","key");--> statement-breakpoint
CREATE INDEX "analysis_report_agent_period_idx" ON "analysis_report" USING btree ("agent_id","period","created_at");--> statement-breakpoint
CREATE INDEX "analysis_report_status_idx" ON "analysis_report" USING btree ("status");--> statement-breakpoint
CREATE INDEX "analysis_report_item_revision_idx" ON "analysis_report_item" USING btree ("report_id","revision","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_source_report_conversation_idx" ON "analysis_source" USING btree ("report_id","conversation_id");--> statement-breakpoint
CREATE INDEX "analysis_source_conversation_idx" ON "analysis_source" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_source_message_position_idx" ON "analysis_source_message" USING btree ("source_id","position");--> statement-breakpoint
CREATE INDEX "analysis_source_message_original_idx" ON "analysis_source_message" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "analysis_usage_record_agent_idx" ON "analysis_usage_record" USING btree ("agent_id");