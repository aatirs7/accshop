CREATE TABLE "delivery_switches" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_switches_key_ck" CHECK ("delivery_switches"."key" in ('comparison', 'claims', 'distribution'))
);
--> statement-breakpoint
CREATE TABLE "partner_ticket_categories" (
	"category_id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"assigned_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_comparison_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"trigger" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"counts" jsonb,
	"errors" jsonb
);
--> statement-breakpoint
CREATE TABLE "ticket_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"discord_name" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"reason" text NOT NULL,
	"confirmed_by_user_id" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"ended_by_user_id" text,
	CONSTRAINT "ticket_confirmations_ended_ck" CHECK (("ticket_confirmations"."ended_at" is null) = ("ticket_confirmations"."ended_reason" is null)),
	CONSTRAINT "ticket_confirmations_reason_ck" CHECK ("ticket_confirmations"."ended_reason" is null or "ticket_confirmations"."ended_reason" in ('revoked', 'evidence_changed', 'confirmed_again'))
);
--> statement-breakpoint
CREATE TABLE "ticket_evidence" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"ticket_name" text NOT NULL,
	"state" text,
	"reason" text,
	"student_id" text,
	"student_name" text,
	"evidence_hash" text,
	"result" text NOT NULL,
	"error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "ticket_evidence_result_ck" CHECK ("ticket_evidence"."result" in ('new', 'same', 'changed', 'closed', 'hidden', 'moved', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "unit_claim_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"distribution_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"discord_name" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_claim_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "unit_distributions" (
	"id" text PRIMARY KEY NOT NULL,
	"slot_id" text NOT NULL,
	"stock_account_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"server_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ticket_name" text NOT NULL,
	"recipient_discord_id" text NOT NULL,
	"recipient_name" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"confirmation_id" text,
	"state" text DEFAULT 'selected' NOT NULL,
	"request_key" text NOT NULL,
	"original_distribution_id" text,
	"created_by_member_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notice_token_hash" text NOT NULL,
	"notice_started_at" timestamp with time zone,
	"notice_message_id" text,
	"notice_error" text,
	"notified_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"claimed_discord_id" text,
	"claimed_name" text,
	"access_ends_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"ended_by_member_id" text,
	"ended_by_user_id" text,
	CONSTRAINT "unit_distributions_notice_token_hash_unique" UNIQUE("notice_token_hash"),
	CONSTRAINT "unit_distributions_notice_message_id_unique" UNIQUE("notice_message_id"),
	CONSTRAINT "unit_distributions_state_ck" CHECK ("unit_distributions"."state" in ('selected', 'notifying', 'notified', 'claimed', 'failed', 'expired', 'revoked')),
	CONSTRAINT "unit_distributions_notified_ck" CHECK (("unit_distributions"."notified_at" is null) = ("unit_distributions"."notice_message_id" is null) and ("unit_distributions"."state" <> 'notified' or "unit_distributions"."notified_at" is not null)),
	CONSTRAINT "unit_distributions_claimed_ck" CHECK (("unit_distributions"."state" <> 'claimed' or "unit_distributions"."claimed_at" is not null) and num_nonnulls("unit_distributions"."claimed_at", "unit_distributions"."claimed_discord_id", "unit_distributions"."claimed_name", "unit_distributions"."access_ends_at") in (0, 4) and ("unit_distributions"."claimed_discord_id" is null or "unit_distributions"."claimed_discord_id" = "unit_distributions"."recipient_discord_id"))
);
--> statement-breakpoint
ALTER TABLE "delivery_switches" ADD CONSTRAINT "delivery_switches_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_ticket_categories" ADD CONSTRAINT "partner_ticket_categories_server_id_support_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."support_servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_ticket_categories" ADD CONSTRAINT "partner_ticket_categories_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_ticket_categories" ADD CONSTRAINT "partner_ticket_categories_assigned_by_user_id_users_id_fk" FOREIGN KEY ("assigned_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_confirmations" ADD CONSTRAINT "ticket_confirmations_server_id_support_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."support_servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_confirmations" ADD CONSTRAINT "ticket_confirmations_confirmed_by_user_id_users_id_fk" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_confirmations" ADD CONSTRAINT "ticket_confirmations_ended_by_user_id_users_id_fk" FOREIGN KEY ("ended_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_evidence" ADD CONSTRAINT "ticket_evidence_server_id_support_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."support_servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_claim_sessions" ADD CONSTRAINT "unit_claim_sessions_distribution_id_unit_distributions_id_fk" FOREIGN KEY ("distribution_id") REFERENCES "public"."unit_distributions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_slot_id_account_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."account_slots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_stock_account_id_stock_accounts_id_fk" FOREIGN KEY ("stock_account_id") REFERENCES "public"."stock_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_server_id_support_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."support_servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_confirmation_id_ticket_confirmations_id_fk" FOREIGN KEY ("confirmation_id") REFERENCES "public"."ticket_confirmations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_created_by_member_id_partner_members_id_fk" FOREIGN KEY ("created_by_member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_ended_by_member_id_partner_members_id_fk" FOREIGN KEY ("ended_by_member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_distributions" ADD CONSTRAINT "unit_distributions_ended_by_user_id_users_id_fk" FOREIGN KEY ("ended_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partner_ticket_categories_partner_idx" ON "partner_ticket_categories" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "ticket_comparison_runs_started_idx" ON "ticket_comparison_runs" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_confirmations_active_uq" ON "ticket_confirmations" USING btree ("channel_id") WHERE "ticket_confirmations"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "ticket_evidence_server_idx" ON "ticket_evidence" USING btree ("server_id","checked_at");--> statement-breakpoint
CREATE INDEX "unit_claim_sessions_distribution_idx" ON "unit_claim_sessions" USING btree ("distribution_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "unit_distributions_live_uq" ON "unit_distributions" USING btree ("slot_id") WHERE "unit_distributions"."state" in ('selected', 'notifying', 'notified', 'claimed') or "unit_distributions"."claimed_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "unit_distributions_request_uq" ON "unit_distributions" USING btree ("partner_id","request_key");--> statement-breakpoint
CREATE INDEX "unit_distributions_partner_idx" ON "unit_distributions" USING btree ("partner_id","created_at");--> statement-breakpoint
CREATE INDEX "unit_distributions_channel_idx" ON "unit_distributions" USING btree ("channel_id");