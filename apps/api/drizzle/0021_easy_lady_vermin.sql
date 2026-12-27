ALTER TYPE "public"."mcp_auth_mode" ADD VALUE 'oauth';--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_auth_fields_check";--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_client_id" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_client_secret" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_issuer" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_client_info" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_tokens" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_server_info" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_config_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "oauth_pending" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_auth_fields_check" CHECK ((
				(
					("mcp_server"."auth_mode" IS NULL OR "mcp_server"."auth_mode" = 'none')
						AND "mcp_server"."headers" IS NULL
				) OR (
					"mcp_server"."auth_mode" IS NOT DISTINCT FROM 'headers' AND "mcp_server"."headers" IS NOT NULL
				) OR (
					"mcp_server"."auth_mode" IS NOT DISTINCT FROM 'oauth' AND "mcp_server"."headers" IS NULL
				)
			) AND (
				"mcp_server"."auth_mode" IS NOT DISTINCT FROM 'oauth'
				OR (
					"mcp_server"."oauth_client_id" IS NULL AND "mcp_server"."oauth_client_secret" IS NULL
					AND "mcp_server"."oauth_issuer" IS NULL AND "mcp_server"."oauth_client_info" IS NULL
					AND "mcp_server"."oauth_tokens" IS NULL AND "mcp_server"."oauth_server_info" IS NULL
					AND "mcp_server"."oauth_pending" IS NULL
				)
			));