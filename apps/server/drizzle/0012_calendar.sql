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
CREATE INDEX "calendar_source_sync_idx" ON "calendar_source" USING btree ("next_sync_at");