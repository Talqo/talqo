CREATE TYPE "public"."embed_launcher_size" AS ENUM('small', 'medium', 'large');--> statement-breakpoint
ALTER TABLE "embed" ADD COLUMN "launcher_size" "embed_launcher_size" DEFAULT 'medium' NOT NULL;