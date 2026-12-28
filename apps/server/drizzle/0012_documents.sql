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
ALTER TABLE "document" ADD CONSTRAINT "document_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_attachment_id_attachment_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_part" ADD CONSTRAINT "document_part_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_attachment_idx" ON "document" USING btree ("attachment_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_file_idx" ON "document" USING btree ("file_id","user_id");--> statement-breakpoint
CREATE INDEX "document_user_idx" ON "document" USING btree ("user_id","asked_by","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "document_part_idx" ON "document_part" USING btree ("document_id","position");--> statement-breakpoint
CREATE INDEX "document_part_search_idx" ON "document_part" USING gin ("search");