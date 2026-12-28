CREATE TABLE "calendar" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"user_id" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'sky' NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"can_write" boolean DEFAULT false NOT NULL,
	"main" boolean DEFAULT false NOT NULL,
	"shown" boolean DEFAULT true NOT NULL,
	"busy" boolean DEFAULT true NOT NULL,
	"sync_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_event" (
	"id" text PRIMARY KEY NOT NULL,
	"calendar_id" text NOT NULL,
	"external_id" text,
	"uid" text NOT NULL,
	"original" text DEFAULT '' NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"place" text DEFAULT '' NOT NULL,
	"link" text,
	"all_day" boolean DEFAULT false NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"rules" text[] DEFAULT '{}' NOT NULL,
	"until" timestamp with time zone,
	"organizer" jsonb,
	"mine" boolean DEFAULT true NOT NULL,
	"guests" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answer" text,
	"free" boolean DEFAULT false NOT NULL,
	"remind_before" integer,
	"thread_id" text,
	"offer_id" text,
	"held_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_mail" (
	"message_id" text PRIMARY KEY NOT NULL,
	"ics" text NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"method" text,
	"uid" text,
	"original" text DEFAULT '' NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"stamp" timestamp with time zone,
	"answer" text,
	"answered_at" timestamp with time zone,
	"ignored" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_offer" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text,
	"draft_id" text,
	"times" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_source" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"account_id" text,
	"name" text NOT NULL,
	"secret" text,
	"state" text DEFAULT 'ready' NOT NULL,
	"problem" text,
	"etag" text,
	"listed_at" timestamp with time zone,
	"next_sync_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_told" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_told_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "document" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"attachment_id" text,
	"file_id" text,
	"state" text NOT NULL,
	"asked_by" text NOT NULL,
	"kind" text,
	"total" integer DEFAULT 0 NOT NULL,
	"cut" boolean DEFAULT false NOT NULL,
	"note" text,
	"problem" text,
	"claimed_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_part" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"text" text NOT NULL,
	"rows" jsonb,
	"first" integer,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, left("document_part"."text", 200000)) || to_tsvector('simple'::regconfig, left("document_part"."text", 200000))) STORED
);
--> statement-breakpoint
CREATE TABLE "follow_up" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"mailbox_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"thread_ids" text[] NOT NULL,
	"plan_id" text,
	"plan_name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"mode" text NOT NULL,
	"addresses" text[] NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_sent_at" timestamp with time zone NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone,
	"state" text DEFAULT 'running' NOT NULL,
	"result" text,
	"note" text,
	"away_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "follow_up_choice" (
	"outgoing_id" text PRIMARY KEY NOT NULL,
	"plan_id" text,
	"mode" text
);
--> statement-breakpoint
CREATE TABLE "follow_up_mail" (
	"follow_up_id" text NOT NULL,
	"step" integer NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"state" text DEFAULT 'ready' NOT NULL,
	"outgoing_id" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_up_mail_follow_up_id_step_pk" PRIMARY KEY("follow_up_id","step")
);
--> statement-breakpoint
CREATE TABLE "follow_up_plan" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "held_mail" (
	"outgoing_id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"why" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "never_write" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"address" text NOT NULL,
	"why" text NOT NULL,
	"note" text,
	"allowed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sender_check" (
	"mailbox_id" text PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"handled_by" text,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sender_pause" (
	"mailbox_id" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"failed" integer NOT NULL,
	"out_of" integer NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"over_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "person" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text,
	"organisation" text,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"keep_weeks" integer,
	"quiet_until" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"about" jsonb,
	"about_at" timestamp with time zone,
	"about_claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_address" (
	"user_id" text NOT NULL,
	"address" text NOT NULL,
	"person_id" text NOT NULL,
	CONSTRAINT "person_address_user_id_address_pk" PRIMARY KEY("user_id","address")
);
--> statement-breakpoint
CREATE TABLE "person_apart" (
	"user_id" text NOT NULL,
	"one" text NOT NULL,
	"other" text NOT NULL,
	CONSTRAINT "person_apart_user_id_one_other_pk" PRIMARY KEY("user_id","one","other")
);
--> statement-breakpoint
CREATE TABLE "person_note" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_device" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reached_at" timestamp with time zone,
	CONSTRAINT "push_device_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE TABLE "push_key" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_told" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"held" jsonb,
	CONSTRAINT "push_told_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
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
CREATE TABLE "team_approval" (
	"outgoing_id" text PRIMARY KEY NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"send_at" timestamp with time zone,
	"decided_by" text,
	"note" text DEFAULT '' NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_case" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"assigned_to" text,
	"assigned_at" timestamp with time zone,
	"looked_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_event" (
	"id" serial PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"user_id" text,
	"name" text DEFAULT '' NOT NULL,
	"deed" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_invite" (
	"id" text PRIMARY KEY NOT NULL,
	"key_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"mailbox_ids" text[] NOT NULL,
	"role" text NOT NULL,
	"address" text,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"claimed_by" text,
	"used_at" timestamp with time zone,
	"used_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_member" (
	"mailbox_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"signature" text DEFAULT '' NOT NULL,
	"in_combined" boolean DEFAULT true NOT NULL,
	"takes" boolean DEFAULT true NOT NULL,
	"hours" jsonb,
	"away_until" timestamp with time zone,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_member_mailbox_id_user_id_pk" PRIMARY KEY("mailbox_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_note" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"user_id" text,
	"text" text NOT NULL,
	"mentions" text[] DEFAULT '{}' NOT NULL,
	"seen_by" text[] DEFAULT '{}' NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_presence" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"doing" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_presence_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_seen" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"starred" boolean DEFAULT false NOT NULL,
	CONSTRAINT "team_seen_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_share" (
	"mailbox_id" text PRIMARY KEY NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_to" text,
	"hand_since" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "outgoing" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "outgoing" ADD COLUMN "calendar" jsonb;--> statement-breakpoint
ALTER TABLE "calendar" ADD CONSTRAINT "calendar_source_id_calendar_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."calendar_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar" ADD CONSTRAINT "calendar_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_calendar_id_calendar_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendar"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_mail" ADD CONSTRAINT "calendar_mail_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_offer" ADD CONSTRAINT "calendar_offer_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_offer" ADD CONSTRAINT "calendar_offer_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_source" ADD CONSTRAINT "calendar_source_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_source" ADD CONSTRAINT "calendar_source_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_told" ADD CONSTRAINT "calendar_told_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_attachment_id_attachment_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_part" ADD CONSTRAINT "document_part_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up" ADD CONSTRAINT "follow_up_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up" ADD CONSTRAINT "follow_up_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up" ADD CONSTRAINT "follow_up_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up" ADD CONSTRAINT "follow_up_plan_id_follow_up_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."follow_up_plan"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_choice" ADD CONSTRAINT "follow_up_choice_outgoing_id_outgoing_id_fk" FOREIGN KEY ("outgoing_id") REFERENCES "public"."outgoing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_choice" ADD CONSTRAINT "follow_up_choice_plan_id_follow_up_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."follow_up_plan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_mail" ADD CONSTRAINT "follow_up_mail_follow_up_id_follow_up_id_fk" FOREIGN KEY ("follow_up_id") REFERENCES "public"."follow_up"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_plan" ADD CONSTRAINT "follow_up_plan_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_mail" ADD CONSTRAINT "held_mail_outgoing_id_outgoing_id_fk" FOREIGN KEY ("outgoing_id") REFERENCES "public"."outgoing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_mail" ADD CONSTRAINT "held_mail_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "never_write" ADD CONSTRAINT "never_write_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_check" ADD CONSTRAINT "sender_check_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_pause" ADD CONSTRAINT "sender_pause_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_address" ADD CONSTRAINT "person_address_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_address" ADD CONSTRAINT "person_address_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_apart" ADD CONSTRAINT "person_apart_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_note" ADD CONSTRAINT "person_note_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_device" ADD CONSTRAINT "push_device_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_told" ADD CONSTRAINT "push_told_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_connection" ADD CONSTRAINT "mail_connection_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_folder" ADD CONSTRAINT "mail_folder_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_place" ADD CONSTRAINT "mail_place_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_place" ADD CONSTRAINT "mail_place_folder_id_mail_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."mail_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_approval" ADD CONSTRAINT "team_approval_outgoing_id_outgoing_id_fk" FOREIGN KEY ("outgoing_id") REFERENCES "public"."outgoing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_approval" ADD CONSTRAINT "team_approval_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_case" ADD CONSTRAINT "team_case_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_case" ADD CONSTRAINT "team_case_assigned_to_user_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event" ADD CONSTRAINT "team_event_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event" ADD CONSTRAINT "team_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event" ADD CONSTRAINT "team_event_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invite" ADD CONSTRAINT "team_invite_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invite" ADD CONSTRAINT "team_invite_used_by_user_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_note" ADD CONSTRAINT "team_note_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_note" ADD CONSTRAINT "team_note_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_presence" ADD CONSTRAINT "team_presence_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_presence" ADD CONSTRAINT "team_presence_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_seen" ADD CONSTRAINT "team_seen_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_seen" ADD CONSTRAINT "team_seen_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_share" ADD CONSTRAINT "team_share_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_external_idx" ON "calendar" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "calendar_user_idx" ON "calendar" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_event_uid_idx" ON "calendar_event" USING btree ("calendar_id","uid","original");--> statement-breakpoint
CREATE INDEX "calendar_event_external_idx" ON "calendar_event" USING btree ("calendar_id","external_id");--> statement-breakpoint
CREATE INDEX "calendar_event_time_idx" ON "calendar_event" USING btree ("calendar_id","start_at");--> statement-breakpoint
CREATE INDEX "calendar_event_thread_idx" ON "calendar_event" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "calendar_mail_uid_idx" ON "calendar_mail" USING btree ("uid");--> statement-breakpoint
CREATE INDEX "calendar_mail_state_idx" ON "calendar_mail" USING btree ("state");--> statement-breakpoint
CREATE INDEX "calendar_offer_user_idx" ON "calendar_offer" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "calendar_offer_thread_idx" ON "calendar_offer" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "calendar_source_user_idx" ON "calendar_source" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_source_account_idx" ON "calendar_source" USING btree ("user_id","account_id");--> statement-breakpoint
CREATE INDEX "calendar_source_sync_idx" ON "calendar_source" USING btree ("next_sync_at");--> statement-breakpoint
CREATE UNIQUE INDEX "document_attachment_idx" ON "document" USING btree ("attachment_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_file_idx" ON "document" USING btree ("file_id","user_id");--> statement-breakpoint
CREATE INDEX "document_user_idx" ON "document" USING btree ("user_id","asked_by","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "document_part_idx" ON "document_part" USING btree ("document_id","position");--> statement-breakpoint
CREATE INDEX "document_part_search_idx" ON "document_part" USING gin ("search");--> statement-breakpoint
CREATE INDEX "follow_up_due_idx" ON "follow_up" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "follow_up_user_idx" ON "follow_up" USING btree ("user_id","state","finished_at");--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_running_idx" ON "follow_up" USING btree ("thread_id") WHERE "follow_up"."state" <> 'finished';--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_mail_outgoing_idx" ON "follow_up_mail" USING btree ("outgoing_id");--> statement-breakpoint
CREATE INDEX "follow_up_plan_user_idx" ON "follow_up_plan" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "held_mail_mailbox_idx" ON "held_mail" USING btree ("mailbox_id");--> statement-breakpoint
CREATE UNIQUE INDEX "never_write_address_idx" ON "never_write" USING btree ("user_id","address");--> statement-breakpoint
CREATE INDEX "person_user_idx" ON "person" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "person_address_person_idx" ON "person_address" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_note_person_idx" ON "person_note" USING btree ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "push_device_user_idx" ON "push_device" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "push_told_at_idx" ON "push_told" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_folder_external_idx" ON "mail_folder" USING btree ("mailbox_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_place_uid_idx" ON "mail_place" USING btree ("folder_id","uid");--> statement-breakpoint
CREATE INDEX "mail_place_key_idx" ON "mail_place" USING btree ("mailbox_id","key");--> statement-breakpoint
CREATE INDEX "mail_place_todo_idx" ON "mail_place" USING btree ("mailbox_id","fetched","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "team_approval_state_idx" ON "team_approval" USING btree ("state");--> statement-breakpoint
CREATE INDEX "team_case_person_idx" ON "team_case" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX "team_event_thread_idx" ON "team_event" USING btree ("thread_id","id");--> statement-breakpoint
CREATE INDEX "team_event_message_idx" ON "team_event" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_invite_key_idx" ON "team_invite" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "team_invite_user_idx" ON "team_invite" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "team_member_user_idx" ON "team_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "team_note_thread_idx" ON "team_note" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "team_presence_at_idx" ON "team_presence" USING btree ("at");--> statement-breakpoint
ALTER TABLE "outgoing" ADD CONSTRAINT "outgoing_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;