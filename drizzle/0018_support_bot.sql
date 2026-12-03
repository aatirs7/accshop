CREATE TABLE "support_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"reply_to_message_id" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"escalate" boolean DEFAULT false NOT NULL,
	"category" text,
	"reason" text,
	"auto" boolean DEFAULT false NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"sent_message_id" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_drafts_reply_to_message_id_unique" UNIQUE("reply_to_message_id")
);
--> statement-breakpoint
CREATE TABLE "support_knowledge" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"source_ticket_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"discord_message_id" text NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_messages_discord_message_id_unique" UNIQUE("discord_message_id")
);
--> statement-breakpoint
CREATE TABLE "support_servers" (
	"id" text PRIMARY KEY NOT NULL,
	"guild_id" text NOT NULL,
	"name" text NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"ticket_category_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"staff_role_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_servers_guild_id_unique" UNIQUE("guild_id")
);
--> statement-breakpoint
CREATE TABLE "support_tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"name" text NOT NULL,
	"opener_id" text,
	"opener_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"ai_paused" boolean DEFAULT false NOT NULL,
	"pause_reason" text,
	"human_joined" boolean DEFAULT false NOT NULL,
	"category" text,
	"summary" text,
	"last_message_id" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone,
	"first_reply_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"learned" boolean DEFAULT false NOT NULL,
	CONSTRAINT "support_tickets_channel_id_unique" UNIQUE("channel_id")
);
--> statement-breakpoint
ALTER TABLE "support_drafts" ADD CONSTRAINT "support_drafts_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_drafts" ADD CONSTRAINT "support_drafts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_knowledge" ADD CONSTRAINT "support_knowledge_source_ticket_id_support_tickets_id_fk" FOREIGN KEY ("source_ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_server_id_support_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."support_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_drafts_status_idx" ON "support_drafts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "support_knowledge_status_idx" ON "support_knowledge" USING btree ("status");--> statement-breakpoint
CREATE INDEX "support_messages_ticket_idx" ON "support_messages" USING btree ("ticket_id","sent_at");--> statement-breakpoint
CREATE INDEX "support_tickets_status_idx" ON "support_tickets" USING btree ("status");