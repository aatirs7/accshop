CREATE TABLE "account_access_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"link_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_access_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"link_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_access_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "account_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"recipient_email" text NOT NULL,
	"request_key" text NOT NULL,
	"state" text DEFAULT 'sending' NOT NULL,
	"handover_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"first_opened_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_deliveries_request_key_unique" UNIQUE("request_key"),
	CONSTRAINT "account_deliveries_state_ck" CHECK ("account_deliveries"."state" in ('sending', 'sent', 'uncertain', 'failed', 'cancelled')),
	CONSTRAINT "account_deliveries_sent_ck" CHECK (("account_deliveries"."state" = 'sent') = ("account_deliveries"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "account_delivery_links" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"purpose" text NOT NULL,
	"token_hash" text NOT NULL,
	"mail" jsonb NOT NULL,
	"send_state" text DEFAULT 'sending' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_tried_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_id" text,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_delivery_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "account_delivery_links_state_ck" CHECK ("account_delivery_links"."send_state" in ('sending', 'sent', 'uncertain', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "account_delivery_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_delivery_units" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"deliverable_id" text NOT NULL,
	"stock_account_id" text NOT NULL,
	"position" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_access_codes" ADD CONSTRAINT "account_access_codes_link_id_account_delivery_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."account_delivery_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_access_sessions" ADD CONSTRAINT "account_access_sessions_link_id_account_delivery_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."account_delivery_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_deliveries" ADD CONSTRAINT "account_deliveries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_deliveries" ADD CONSTRAINT "account_deliveries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_delivery_links" ADD CONSTRAINT "account_delivery_links_delivery_id_account_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."account_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_delivery_links" ADD CONSTRAINT "account_delivery_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_delivery_settings" ADD CONSTRAINT "account_delivery_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_delivery_units" ADD CONSTRAINT "account_delivery_units_delivery_id_account_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."account_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_delivery_units" ADD CONSTRAINT "account_delivery_units_deliverable_id_deliverables_id_fk" FOREIGN KEY ("deliverable_id") REFERENCES "public"."deliverables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_access_codes_link_idx" ON "account_access_codes" USING btree ("link_id","created_at");--> statement-breakpoint
CREATE INDEX "account_access_sessions_link_idx" ON "account_access_sessions" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX "account_deliveries_order_idx" ON "account_deliveries" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "account_delivery_links_delivery_idx" ON "account_delivery_links" USING btree ("delivery_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "account_delivery_links_live_uq" ON "account_delivery_links" USING btree ("delivery_id") WHERE "account_delivery_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "account_delivery_units_delivery_idx" ON "account_delivery_units" USING btree ("delivery_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_delivery_units_active_uq" ON "account_delivery_units" USING btree ("deliverable_id") WHERE "account_delivery_units"."active";