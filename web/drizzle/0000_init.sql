CREATE TABLE "finals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"asset_id" text,
	"plan_id" uuid,
	"title" text NOT NULL,
	"title_is_default" boolean DEFAULT true NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"steps" jsonb NOT NULL,
	"description" jsonb,
	"description_edited" boolean DEFAULT false NOT NULL,
	"description_prompt" text,
	"captions" jsonb,
	"captions_prompt" text,
	"selected" jsonb,
	"draft" jsonb,
	"feedback" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ideas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"folded" integer DEFAULT 0 NOT NULL,
	"readiness" text,
	"brief" jsonb,
	"brief_source" text,
	"assumptions" jsonb,
	"questions" jsonb,
	"viability" jsonb,
	"prompts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"plan_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspirations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"url" text DEFAULT '' NOT NULL,
	"shortcode" text,
	"source" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"immich_asset_id" text,
	"video_file" text,
	"meta" jsonb,
	"analysis" jsonb,
	"concept" jsonb,
	"analysis_prompt" text,
	"viability" jsonb,
	"viability_prompt" text,
	"overridden" boolean DEFAULT false NOT NULL,
	"plan_id" uuid,
	"run_id" uuid NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"run_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_flags" (
	"asset_id" text PRIMARY KEY NOT NULL,
	"excluded" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"concept" jsonb NOT NULL,
	"title" text NOT NULL,
	"format" text NOT NULL,
	"status" text NOT NULL,
	"build" text NOT NULL,
	"error" text,
	"shoot_day" boolean DEFAULT false NOT NULL,
	"hooks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"shots" jsonb NOT NULL,
	"audio" jsonb NOT NULL,
	"edit_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"clip_pack" jsonb DEFAULT '{"status":"none"}'::jsonb NOT NULL,
	"final_id" uuid,
	"posted_at" timestamp with time zone,
	"posted_numbers" jsonb,
	"run_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"chat" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"folded" integer DEFAULT 0 NOT NULL,
	"prompts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"steps" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock" (
	"id" text PRIMARY KEY NOT NULL,
	"results" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "finals_asset_id" ON "finals" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "finals_created_at" ON "finals" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ideas_updated_at" ON "ideas" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inspirations_shortcode" ON "inspirations" USING btree ("shortcode");--> statement-breakpoint
CREATE INDEX "inspirations_created_at" ON "inspirations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "jobs_queued" ON "jobs" USING btree ("created_at") WHERE "jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "jobs_status" ON "jobs" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_source" ON "plans" USING btree ("source_kind","source_id");--> statement-breakpoint
CREATE INDEX "plans_updated_at" ON "plans" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "plans_posted_at" ON "plans" USING btree ("posted_at");--> statement-breakpoint
CREATE INDEX "runs_finished_at" ON "runs" USING btree ("finished_at");