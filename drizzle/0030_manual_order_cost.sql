ALTER TABLE "manual_orders" ADD COLUMN "profit_entered" boolean;--> statement-breakpoint
ALTER TABLE "manual_orders" ADD COLUMN "accounts" integer;--> statement-breakpoint
ALTER TABLE "manual_orders" ADD COLUMN "supplier_id" text;--> statement-breakpoint
ALTER TABLE "manual_orders" ADD CONSTRAINT "manual_orders_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;