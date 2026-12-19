import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/lib/db";
import { partners, users } from "@/lib/db/schema";

/**
 * An admin creates an approved wholesale partner directly, without a public
 * application. Same rows the approval flow writes (a user and a partner), but
 * nothing is emailed, no password is set, no referral commission is set and
 * no referral code is made. Wholesale pricing is set afterwards on the
 * partner's page, as with an approved application.
 *
 * Duplicates are never merged: a partner with the same name or email, or any
 * other account on the email, is reported back so the admin can open it.
 */

export type ExistingRecord = { kind: "partner" | "account"; id: string; name: string; href: string };
export type CreatePartnerResult =
  | { ok: true; partnerId: string; businessName: string }
  | { ok: false; error: string; existing?: ExistingRecord };

const schema = z.object({
  businessName: z
    .string()
    .transform((v) => v.trim().replace(/\s+/g, " "))
    .pipe(z.string().min(2).max(120)),
  email: z
    .string()
    .transform((v) => v.trim().toLowerCase())
    .pipe(z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  emailVerified: z.literal(true),
});

export type CreatePartnerInput = { businessName: unknown; email: unknown; emailVerified: unknown; actorUserId: string };

/** Lowercased, trimmed, single spaced: the form a duplicate name is compared in. */
const nameKey = sql`regexp_replace(lower(trim(${partners.businessName})), '\\s+', ' ', 'g')`;

async function findExisting(db: Database, businessName: string, email: string): Promise<{ error: string; existing: ExistingRecord } | null> {
  const [user] = await db.select({ id: users.id, role: users.role, name: users.name }).from(users).where(eq(users.email, email));
  if (user) {
    const [p] = await db.select({ id: partners.id, name: partners.businessName }).from(partners).where(eq(partners.userId, user.id));
    if (p) {
      return {
        error: `A partner with this email already exists: ${p.name}. Nothing was created.`,
        existing: { kind: "partner", id: p.id, name: p.name, href: `/admin/partners/${p.id}` },
      };
    }
    if (user.role === "admin") {
      return {
        error: "That email belongs to a staff account. Use the partner's own email. Nothing was created.",
        existing: { kind: "account", id: user.id, name: "Staff account", href: "/admin/partners" },
      };
    }
    return {
      error: "That email already has an account on the store. Nothing was created and nothing was merged.",
      existing: { kind: "account", id: user.id, name: user.name || "Existing account", href: `/admin/customers/${user.id}` },
    };
  }
  const [byName] = await db
    .select({ id: partners.id, name: partners.businessName })
    .from(partners)
    .where(sql`${nameKey} = ${businessName.toLowerCase()}`);
  if (byName) {
    return {
      error: `A partner with this name already exists: ${byName.name}. Nothing was created.`,
      existing: { kind: "partner", id: byName.id, name: byName.name, href: `/admin/partners/${byName.id}` },
    };
  }
  return null;
}

export async function createPartnerDirect(db: Database, input: CreatePartnerInput): Promise<CreatePartnerResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "businessName") return { ok: false, error: "Enter the partner's business or display name, 2 to 120 characters." };
    if (field === "email") return { ok: false, error: "Enter a valid contact email for the partner." };
    return { ok: false, error: "Tick the box to confirm you have verified this email with the partner." };
  }
  const { businessName, email } = parsed.data;

  const dup = await findExisting(db, businessName, email);
  if (dup) return { ok: false, ...dup };

  try {
    const partnerId = await db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({ email, name: businessName, role: "partner" }).returning({ id: users.id });
      const [p] = await tx
        .insert(partners)
        .values({
          userId: user.id,
          businessName,
          status: "approved",
          commissionRateBps: null,
          approvedAt: new Date(),
          notes: "Created by an admin, not from an application. Contact email confirmed by the admin.",
        })
        .returning({ id: partners.id });
      return p.id;
    });
    return { ok: true, partnerId, businessName };
  } catch (e) {
    // Two saves racing on the same email: the unique email wins, the second is a duplicate.
    const dupAfter = await findExisting(db, businessName, email);
    if (dupAfter) return { ok: false, ...dupAfter };
    console.error("[partner create] failed:", e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: "The partner could not be saved. Try again." };
  }
}
