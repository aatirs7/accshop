ALTER TABLE "bulk_inquiries" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bulk_inquiries" ADD COLUMN "archive_note" text;--> statement-breakpoint
ALTER TABLE "delivery_settings" ADD COLUMN "max_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_settings" ADD COLUMN "target_min_hours" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_settings" ADD COLUMN "target_max_hours" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "eta_hours" integer;