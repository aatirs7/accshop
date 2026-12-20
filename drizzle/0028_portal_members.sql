CREATE TABLE "partner_members" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by_user_id" text,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_by_user_id" text,
	"removed_at" timestamp with time zone,
	"last_sign_in_at" timestamp with time zone,
	CONSTRAINT "partner_members_status_check" CHECK ("partner_members"."status" in ('active', 'removed')),
	CONSTRAINT "partner_members_role_check" CHECK ("partner_members"."role" in ('member'))
);
--> statement-breakpoint
CREATE TABLE "portal_audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_member_id" text,
	"actor_user_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_audit_actor_check" CHECK ("portal_audit_events"."actor_kind" in ('member', 'admin', 'system'))
);
--> statement-breakpoint
CREATE TABLE "portal_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"device_label" text NOT NULL,
	"trusted" boolean DEFAULT false NOT NULL,
	"method" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "portal_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "portal_sign_in_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "portal_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partner_members" ADD CONSTRAINT "partner_members_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_members" ADD CONSTRAINT "partner_members_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_members" ADD CONSTRAINT "partner_members_removed_by_user_id_users_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_audit_events" ADD CONSTRAINT "portal_audit_events_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_audit_events" ADD CONSTRAINT "portal_audit_events_actor_member_id_partner_members_id_fk" FOREIGN KEY ("actor_member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_audit_events" ADD CONSTRAINT "portal_audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_member_id_partner_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sign_in_codes" ADD CONSTRAINT "portal_sign_in_codes_member_id_partner_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partner_members_partner_idx" ON "partner_members" USING btree ("partner_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "partner_members_active_email_unique" ON "partner_members" USING btree ("email") WHERE "partner_members"."status" = 'active';--> statement-breakpoint
CREATE INDEX "portal_audit_partner_idx" ON "portal_audit_events" USING btree ("partner_id","created_at");--> statement-breakpoint
CREATE INDEX "portal_sessions_member_idx" ON "portal_sessions" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "portal_codes_member_idx" ON "portal_sign_in_codes" USING btree ("member_id","created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "portal_audit_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'portal_audit_events is append only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "portal_audit_events_append_only" BEFORE UPDATE OR DELETE ON "portal_audit_events" FOR EACH ROW EXECUTE FUNCTION "portal_audit_append_only"();
