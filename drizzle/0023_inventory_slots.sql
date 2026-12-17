CREATE TABLE "account_slots" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"deliverable_id" text,
	"manual_order_id" text,
	"bulk_sale_id" text,
	"position" integer DEFAULT 1 NOT NULL,
	"recipient" text,
	"stock_account_id" text,
	"supplier_id" text,
	"unit_cost_cents" integer,
	"assigned_at" timestamp with time zone,
	"assigned_by" text,
	"delivered_at" timestamp with time zone,
	"replaces_slot_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"slot_id" text NOT NULL,
	"stock_account_id" text NOT NULL,
	"action" text NOT NULL,
	"supplier_id" text,
	"cost_cents" integer,
	"actor_user_id" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "replacements" ADD COLUMN "slot_id" text;--> statement-breakpoint
ALTER TABLE "replacements" ADD COLUMN "stock_account_id" text;--> statement-breakpoint
ALTER TABLE "replacements" ADD COLUMN "dup_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "replacements" ADD COLUMN "dup_reviewed_by" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "unit_cost_cents" integer;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_deliverable_id_deliverables_id_fk" FOREIGN KEY ("deliverable_id") REFERENCES "public"."deliverables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_manual_order_id_manual_orders_id_fk" FOREIGN KEY ("manual_order_id") REFERENCES "public"."manual_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_stock_account_id_stock_accounts_id_fk" FOREIGN KEY ("stock_account_id") REFERENCES "public"."stock_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_slots" ADD CONSTRAINT "account_slots_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_assignments" ADD CONSTRAINT "stock_assignments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_slots_deliverable_uq" ON "account_slots" USING btree ("deliverable_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_slots_stock_uq" ON "account_slots" USING btree ("stock_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_slots_replaces_uq" ON "account_slots" USING btree ("replaces_slot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_slots_manual_pos_uq" ON "account_slots" USING btree ("manual_order_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "account_slots_bulk_pos_uq" ON "account_slots" USING btree ("bulk_sale_id","position");--> statement-breakpoint
CREATE INDEX "stock_assignments_slot_idx" ON "stock_assignments" USING btree ("slot_id");--> statement-breakpoint
CREATE INDEX "stock_assignments_stock_idx" ON "stock_assignments" USING btree ("stock_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_assignments_key_uq" ON "stock_assignments" USING btree ("idempotency_key");--> statement-breakpoint
ALTER TABLE "replacements" ADD CONSTRAINT "replacements_dup_reviewed_by_users_id_fk" FOREIGN KEY ("dup_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "replacements_slot_uq" ON "replacements" USING btree ("slot_id");