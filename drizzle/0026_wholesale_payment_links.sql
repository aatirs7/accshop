CREATE TABLE "bulk_payment_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"bulk_sale_id" text NOT NULL,
	"blitz_order_id" text NOT NULL,
	"processor" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"checkout_url" text NOT NULL,
	"last_status" text,
	"outcome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bulk_payment_attempts_blitz_order_id_unique" UNIQUE("blitz_order_id")
);
--> statement-breakpoint
CREATE TABLE "bulk_payment_events" (
	"id" text PRIMARY KEY NOT NULL,
	"bulk_sale_id" text NOT NULL,
	"type" text NOT NULL,
	"amount_cents" integer,
	"provider_reference" text,
	"detail" jsonb,
	"actor_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bulk_payment_links" (
	"bulk_sale_id" text PRIMARY KEY NOT NULL,
	"order_code" text NOT NULL,
	"token" text NOT NULL,
	"request_key" text,
	"partner_id" text NOT NULL,
	"product_id" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"total_cents" integer NOT NULL,
	"buyer_email" text,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"provider_reference" text,
	"cancelled_at" timestamp with time zone,
	"review_reason" text,
	"review_opened_at" timestamp with time zone,
	"review_resolved_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bulk_payment_links_order_code_unique" UNIQUE("order_code"),
	CONSTRAINT "bulk_payment_links_token_unique" UNIQUE("token"),
	CONSTRAINT "bulk_payment_links_request_key_unique" UNIQUE("request_key"),
	CONSTRAINT "bulk_payment_links_qty_ck" CHECK ("bulk_payment_links"."quantity" > 0),
	CONSTRAINT "bulk_payment_links_price_ck" CHECK ("bulk_payment_links"."unit_price_cents" > 0),
	CONSTRAINT "bulk_payment_links_total_ck" CHECK ("bulk_payment_links"."total_cents" = "bulk_payment_links"."quantity" * "bulk_payment_links"."unit_price_cents"),
	CONSTRAINT "bulk_payment_links_currency_ck" CHECK ("bulk_payment_links"."currency" = 'USD')
);
--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "payment_status" text;--> statement-breakpoint
ALTER TABLE "bulk_payment_attempts" ADD CONSTRAINT "bulk_payment_attempts_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_events" ADD CONSTRAINT "bulk_payment_events_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_events" ADD CONSTRAINT "bulk_payment_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_links" ADD CONSTRAINT "bulk_payment_links_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_links" ADD CONSTRAINT "bulk_payment_links_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_links" ADD CONSTRAINT "bulk_payment_links_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_payment_links" ADD CONSTRAINT "bulk_payment_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_payment_attempts_sale_idx" ON "bulk_payment_attempts" USING btree ("bulk_sale_id");--> statement-breakpoint
CREATE INDEX "bulk_payment_events_sale_idx" ON "bulk_payment_events" USING btree ("bulk_sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bulk_payment_events_paid_uq" ON "bulk_payment_events" USING btree ("bulk_sale_id") WHERE "bulk_payment_events"."type" = 'paid';--> statement-breakpoint
CREATE INDEX "bulk_payment_links_partner_idx" ON "bulk_payment_links" USING btree ("partner_id");--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_payment_status_ck" CHECK ("bulk_sales"."payment_status" is null or "bulk_sales"."payment_status" in ('unpaid', 'paid', 'expired', 'cancelled', 'payment_review'));