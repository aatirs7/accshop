CREATE TYPE "public"."stock_review_status" AS ENUM('legacy_unverified', 'pending', 'approved', 'rejected');--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "review_status" "stock_review_status" DEFAULT 'legacy_unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "contact_kind" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "code_method" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "username_hash" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "contact_hash" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "batch_id" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "flagged" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "flag_reason" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "mailbox_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "check_access_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "check_shop_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "check_inbox_privacy" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "check_device" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "reviewed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "stock_accounts" ADD CONSTRAINT "stock_accounts_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_accounts_review_idx" ON "stock_accounts" USING btree ("review_status","used");--> statement-breakpoint
CREATE INDEX "stock_accounts_username_hash_idx" ON "stock_accounts" USING btree ("username_hash");--> statement-breakpoint
CREATE INDEX "stock_accounts_contact_hash_idx" ON "stock_accounts" USING btree ("contact_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_accounts_identity_uq" ON "stock_accounts" USING btree ("username_hash","contact_hash");