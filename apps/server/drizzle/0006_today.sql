ALTER TABLE "mailbox" ADD COLUMN "archive_on_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "automated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "to_archive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "thread" SET "lane" = 'read', "ask" = NULL, "choices" = '[]'::jsonb, "status" = coalesce("remote_status", "status") WHERE "external_id" IS NOT NULL AND "status" = 'inbox' AND "lane" = 'waiting' AND "sorted_by" <> 'person' AND "people" = '[]'::jsonb;--> statement-breakpoint
UPDATE "thread" SET "prepared_at" = NULL, "prepare_claimed_at" = NULL, "prepare_attempts" = 0 WHERE "external_id" IS NOT NULL AND "status" = 'inbox' AND "sorted_by" = 'rules' AND "lane" IN ('reply', 'waiting');
