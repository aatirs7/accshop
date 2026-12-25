ALTER TABLE "account_delivery_links" ADD COLUMN "arrival" text;--> statement-breakpoint
ALTER TABLE "account_delivery_links" ADD COLUMN "arrival_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "account_delivery_links_provider_idx" ON "account_delivery_links" USING btree ("provider_id");--> statement-breakpoint
ALTER TABLE "account_delivery_links" ADD CONSTRAINT "account_delivery_links_arrival_ck" CHECK ("account_delivery_links"."arrival" is null or "account_delivery_links"."arrival" in ('delayed', 'arrived', 'bounced', 'complained'));