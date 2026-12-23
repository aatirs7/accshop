CREATE TABLE "sale_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text,
	"bulk_sale_id" text,
	"manual_order_id" text,
	"last_channel" text DEFAULT 'unknown' NOT NULL,
	"last_platform" text,
	"last_tag" text,
	"last_at" timestamp with time zone,
	"first_channel" text,
	"first_platform" text,
	"first_tag" text,
	"first_at" timestamp with time zone,
	"known_by" text DEFAULT 'unknown' NOT NULL,
	"moved_payment_method" "payment_method",
	"moved_buyer_user_id" text,
	"set_by" text,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_sources_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "sale_sources_bulk_sale_id_unique" UNIQUE("bulk_sale_id"),
	CONSTRAINT "sale_sources_manual_order_id_unique" UNIQUE("manual_order_id"),
	CONSTRAINT "sale_sources_one_sale_ck" CHECK (num_nonnulls("sale_sources"."order_id", "sale_sources"."bulk_sale_id", "sale_sources"."manual_order_id") = 1),
	CONSTRAINT "sale_sources_last_channel_ck" CHECK ("sale_sources"."last_channel" in ('live', 'post', 'outreach', 'website', 'referral', 'wholesale', 'other', 'unknown')),
	CONSTRAINT "sale_sources_first_channel_ck" CHECK ("sale_sources"."first_channel" is null or "sale_sources"."first_channel" in ('live', 'post', 'outreach', 'website', 'referral', 'wholesale', 'other', 'unknown')),
	CONSTRAINT "sale_sources_last_platform_ck" CHECK ("sale_sources"."last_platform" is null or "sale_sources"."last_platform" in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other')),
	CONSTRAINT "sale_sources_first_platform_ck" CHECK ("sale_sources"."first_platform" is null or "sale_sources"."first_platform" in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other')),
	CONSTRAINT "sale_sources_known_by_ck" CHECK ("sale_sources"."known_by" in ('tracked_link', 'buyer_said', 'owner_chose', 'shop_record', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "source_tags" (
	"tag" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"channel" text NOT NULL,
	"platform" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_tags_channel_ck" CHECK ("source_tags"."channel" in ('live', 'post', 'outreach', 'referral', 'other')),
	CONSTRAINT "source_tags_platform_ck" CHECK ("source_tags"."platform" is null or "source_tags"."platform" in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other'))
);
--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_manual_order_id_manual_orders_id_fk" FOREIGN KEY ("manual_order_id") REFERENCES "public"."manual_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_last_tag_source_tags_tag_fk" FOREIGN KEY ("last_tag") REFERENCES "public"."source_tags"("tag") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_first_tag_source_tags_tag_fk" FOREIGN KEY ("first_tag") REFERENCES "public"."source_tags"("tag") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_moved_buyer_user_id_users_id_fk" FOREIGN KEY ("moved_buyer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_sources" ADD CONSTRAINT "sale_sources_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_tags" ADD CONSTRAINT "source_tags_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;