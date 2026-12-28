CREATE TABLE "mail_connection" (
	"mailbox_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"login" text DEFAULT '' NOT NULL,
	"servers" jsonb,
	"secret" text,
	"folders" text DEFAULT 'all' NOT NULL,
	"done_to" text,
	"leave_trash" boolean DEFAULT false NOT NULL,
	"sent_copy" text DEFAULT 'auto' NOT NULL,
	"saves_sent" boolean DEFAULT false NOT NULL,
	"problem" text,
	"folders_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mail_folder" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'other' NOT NULL,
	"watched" boolean DEFAULT true NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_place" (
	"id" serial PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"folder_id" text NOT NULL,
	"uid" text NOT NULL,
	"key" text NOT NULL,
	"unread" boolean NOT NULL,
	"starred" boolean NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"backlog" boolean DEFAULT false NOT NULL,
	"fetched" boolean DEFAULT false NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"gone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "mail_connection" ADD CONSTRAINT "mail_connection_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_folder" ADD CONSTRAINT "mail_folder_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_place" ADD CONSTRAINT "mail_place_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_place" ADD CONSTRAINT "mail_place_folder_id_mail_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."mail_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_folder_external_idx" ON "mail_folder" USING btree ("mailbox_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_place_uid_idx" ON "mail_place" USING btree ("folder_id","uid");--> statement-breakpoint
CREATE INDEX "mail_place_key_idx" ON "mail_place" USING btree ("mailbox_id","key");--> statement-breakpoint
CREATE INDEX "mail_place_todo_idx" ON "mail_place" USING btree ("mailbox_id","fetched","received_at" DESC NULLS LAST);