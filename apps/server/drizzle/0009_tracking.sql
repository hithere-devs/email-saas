CREATE TABLE "relay" (
	"url" text PRIMARY KEY NOT NULL,
	"cursor" text DEFAULT '' NOT NULL,
	"read_at" timestamp with time zone,
	"problem" text
);
--> statement-breakpoint
CREATE TABLE "tracking_event" (
	"id" serial PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"kind" text NOT NULL,
	"link" integer,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "delivery" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "preferences" ADD COLUMN "tell_opens" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tracking_event" ADD CONSTRAINT "tracking_event_token_tracking_token_fk" FOREIGN KEY ("token") REFERENCES "public"."tracking"("token") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tracking_event_token_idx" ON "tracking_event" USING btree ("token","at");