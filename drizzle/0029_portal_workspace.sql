CREATE TABLE "portal_unit_notes" (
	"slot_id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"student_ref" text,
	"notes" text,
	"distributed_at" timestamp with time zone,
	"updated_by_member_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "portal_brand" jsonb;--> statement-breakpoint
ALTER TABLE "portal_unit_notes" ADD CONSTRAINT "portal_unit_notes_slot_id_account_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."account_slots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_unit_notes" ADD CONSTRAINT "portal_unit_notes_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_unit_notes" ADD CONSTRAINT "portal_unit_notes_updated_by_member_id_partner_members_id_fk" FOREIGN KEY ("updated_by_member_id") REFERENCES "public"."partner_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_unit_notes_partner_idx" ON "portal_unit_notes" USING btree ("partner_id");