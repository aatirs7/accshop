ALTER TYPE "public"."payment_method" ADD VALUE 'blitz';--> statement-breakpoint
CREATE TABLE "payment_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"processor" text DEFAULT 'STRIPE' NOT NULL,
	"secret_ciphertext" "bytea",
	"secret_iv" "bytea",
	"secret_auth_tag" "bytea",
	"key_version" integer,
	"key_hint" text,
	"key_mode" text,
	"has_webhook_secret" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "blitz_order_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_blitz_order_id_unique" UNIQUE("blitz_order_id");