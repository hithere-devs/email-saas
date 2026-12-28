CREATE TABLE "tracking" (
	"token" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"message_id" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	"last_opened_at" timestamp with time zone,
	"auto_loaded_at" timestamp with time zone,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_clicked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "outgoing" ADD COLUMN "track" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tracking" ADD CONSTRAINT "tracking_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking" ADD CONSTRAINT "tracking_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tracking_message_idx" ON "tracking" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "tracking_mailbox_idx" ON "tracking" USING btree ("mailbox_id");