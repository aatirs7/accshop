CREATE TABLE "shop_visits" (
	"visit" text NOT NULL,
	"step" text NOT NULL,
	"device" text NOT NULL,
	"source" text NOT NULL,
	"tag" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_visits_visit_step_pk" PRIMARY KEY("visit","step"),
	CONSTRAINT "shop_visits_step_ck" CHECK ("shop_visits"."step" in ('shop', 'product', 'checkout')),
	CONSTRAINT "shop_visits_device_ck" CHECK ("shop_visits"."device" in ('phone', 'computer', 'unknown')),
	CONSTRAINT "shop_visits_source_ck" CHECK ("shop_visits"."source" in ('tag', 'ref', 'direct', 'unknown'))
);
--> statement-breakpoint
CREATE INDEX "shop_visits_created_idx" ON "shop_visits" USING btree ("created_at");