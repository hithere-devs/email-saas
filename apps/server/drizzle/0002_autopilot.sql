CREATE TABLE "activity" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"text" text NOT NULL,
	"before" jsonb NOT NULL,
	"undone" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "autopilot" (
	"user_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"follow_up_days" integer DEFAULT 3 NOT NULL,
	"style" text DEFAULT '' NOT NULL,
	"style_by" text,
	"style_at" timestamp with time zone,
	"about" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rule" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"text" text NOT NULL,
	"from_address" text,
	"action" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "choices" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "prepared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "prepare_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "prepare_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_thread_id_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot" ADD CONSTRAINT "autopilot_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule" ADD CONSTRAINT "rule_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_thread_idx" ON "activity" USING btree ("thread_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rule_user_idx" ON "rule" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "thread_unprepared_idx" ON "thread" USING btree ("last_message_at") WHERE "thread"."prepared_at" is null;--> statement-breakpoint
UPDATE "thread" SET "choices" = jsonb_build_array(jsonb_build_object('label', 'Prepared reply', 'text', "prepared_reply")) WHERE "prepared_reply" IS NOT NULL;