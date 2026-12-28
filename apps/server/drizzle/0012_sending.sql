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
CREATE INDEX "follow_up_due_idx" ON "follow_up" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "follow_up_user_idx" ON "follow_up" USING btree ("user_id","state","finished_at");--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_running_idx" ON "follow_up" USING btree ("thread_id") WHERE "follow_up"."state" <> 'finished';--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_mail_outgoing_idx" ON "follow_up_mail" USING btree ("outgoing_id");--> statement-breakpoint
CREATE INDEX "follow_up_plan_user_idx" ON "follow_up_plan" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "held_mail_mailbox_idx" ON "held_mail" USING btree ("mailbox_id");--> statement-breakpoint
CREATE UNIQUE INDEX "never_write_address_idx" ON "never_write" USING btree ("user_id","address");