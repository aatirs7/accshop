CREATE TABLE "historical_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"source_tab" text NOT NULL,
	"source_row" integer NOT NULL,
	"added_text" text NOT NULL,
	"added_day" date NOT NULL,
	"status_text" text NOT NULL,
	"status" text NOT NULL,
	"warranty_text" text NOT NULL,
	"warranty_day" date,
	"warranty_state" text NOT NULL,
	"warranty_reading" date,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"client_text" text NOT NULL,
	"by_text" text NOT NULL,
	CONSTRAINT "historical_deliveries_status_ck" CHECK ("historical_deliveries"."status" in ('delivered', 'replaced', 'returned', 'refunded', 'pending', 'unknown')),
	CONSTRAINT "historical_deliveries_warranty_ck" CHECK (case "historical_deliveries"."warranty_state"
      when 'empty' then "historical_deliveries"."warranty_day" is null and "historical_deliveries"."warranty_reading" is null
      when 'unclear' then "historical_deliveries"."warranty_day" is null and "historical_deliveries"."warranty_reading" is null
      when 'read' then "historical_deliveries"."warranty_day" is not null and "historical_deliveries"."warranty_reading" is null
      when 'needs_confirmation' then "historical_deliveries"."warranty_day" is null and "historical_deliveries"."warranty_reading" is not null
      when 'confirmed' then "historical_deliveries"."warranty_day" is not null and "historical_deliveries"."warranty_day" = "historical_deliveries"."warranty_reading" and "historical_deliveries"."confirmed_by" is not null and "historical_deliveries"."confirmed_at" is not null
      else false end)
);
--> statement-breakpoint
CREATE TABLE "historical_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"tab_hashes" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_by" text,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "historical_deliveries" ADD CONSTRAINT "historical_deliveries_import_id_historical_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."historical_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_deliveries" ADD CONSTRAINT "historical_deliveries_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_deliveries" ADD CONSTRAINT "historical_deliveries_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_imports" ADD CONSTRAINT "historical_imports_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_imports" ADD CONSTRAINT "historical_imports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_imports" ADD CONSTRAINT "historical_imports_undone_by_users_id_fk" FOREIGN KEY ("undone_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "historical_deliveries_source_uq" ON "historical_deliveries" USING btree ("partner_id","source_tab","source_row");--> statement-breakpoint
CREATE INDEX "historical_deliveries_import_idx" ON "historical_deliveries" USING btree ("import_id");--> statement-breakpoint
CREATE UNIQUE INDEX "historical_imports_content_uq" ON "historical_imports" USING btree ("content_hash") WHERE "historical_imports"."undone_at" is null;