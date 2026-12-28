CREATE TABLE "file" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"undo_seconds" integer DEFAULT 10 NOT NULL,
	"default_mailbox_id" text,
	"track_by_default" boolean DEFAULT false NOT NULL,
	"remote_images" text DEFAULT 'ask' NOT NULL,
	"after_finish" text DEFAULT 'next' NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachment" ADD COLUMN "file_id" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "label" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "color" text DEFAULT 'plum' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "in_combined" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "autopilot_on" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "follow_up_days" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "style" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "style_by" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "style_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "about" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "signature" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "outgoing" ADD COLUMN "file_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "rule" ADD COLUMN "mailbox_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "notice_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "notice_state" text;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferences" ADD CONSTRAINT "preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferences" ADD CONSTRAINT "preferences_default_mailbox_id_mailbox_id_fk" FOREIGN KEY ("default_mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_user_idx" ON "file" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule" ADD CONSTRAINT "rule_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
UPDATE "mailbox" b SET "autopilot_on" = a."enabled", "follow_up_days" = least(a."follow_up_days", 10), "style" = a."style", "style_by" = a."style_by", "style_at" = a."style_at", "about" = a."about" FROM "autopilot" a WHERE a."user_id" = b."user_id";--> statement-breakpoint
INSERT INTO "preferences" ("user_id", "time_zone") SELECT "user_id", "time_zone" FROM "autopilot" ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "mailbox" SET "label" = left(split_part("address", '@', 1), 24) WHERE "label" = '';--> statement-breakpoint
UPDATE "thread" SET "prepared_at" = NULL, "prepare_claimed_at" = NULL, "prepare_attempts" = 0 WHERE "external_id" IS NOT NULL AND "status" = 'inbox' AND "sorted_by" <> 'person' AND "last_message_at" > now() - interval '7 days';
