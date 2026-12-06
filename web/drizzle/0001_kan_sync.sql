CREATE TABLE "sync_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ideas" ADD COLUMN "kan" jsonb;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "notes" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "due_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "kan" jsonb;