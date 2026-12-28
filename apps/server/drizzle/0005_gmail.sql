ALTER TABLE "attachment" ADD COLUMN "part_id" text;--> statement-breakpoint
ALTER TABLE "attachment" ADD COLUMN "content_id" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "sync_state" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "history_id" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "import_stage" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "import_page_token" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "imported_threads" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "next_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "sync_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "sync_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "rfc_id" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "references" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "remote_labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "remote_status" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "remote_unread" boolean;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "remote_starred" boolean;--> statement-breakpoint
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailbox_sync_idx" ON "mailbox" USING btree ("next_sync_at");--> statement-breakpoint
CREATE UNIQUE INDEX "message_external_idx" ON "message" USING btree ("thread_id","external_id");--> statement-breakpoint
CREATE INDEX "message_external_only_idx" ON "message" USING btree ("external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "thread_external_idx" ON "thread" USING btree ("mailbox_id","external_id");