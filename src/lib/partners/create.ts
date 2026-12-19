import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/lib/db";
import { partners, users } from "@/lib/db/schema";
import { adminEmails } from "@/lib/env";

/**
 * An admin creates an approved wholesale partner directly, without a public
 * application. Same rows the approval flow writes (a user and a partner), but
 * nothing is emailed, no password is set, no referral commission is set and
 * no referral code is made. Wholesale pricing is set afterwards on the
 * partner's page, as with an approved application.
 *
 * The contact email is optional. Without one the partner is a name-only
 * wholesale organization: a partner row and no user row, so there is nothing
 * to sign in with, no portal, no referral access and no commission. It can be
 * picked in Create payment link like any approved partner. A genuine contact
 * email can be linked later with linkPartnerContactEmail, which runs the same
 * duplicate checks and keeps the same partner id and all its history.
 *
 * Duplicates are never merged: a partner with the same name or email, or any
 * other account on the email, is reported back so the admin can open it.
 */

export type ExistingRecord = { kind: "partner" | "account"; id: string; name: string; href: string };
export type CreatePartnerResult =
  | { ok: true; partnerId: string; businessName: string }
  | { ok: false; error: string; existing?: ExistingRecord };

const nameSchema = z
  .string()
  .transform((v) => v.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(2).max(120));
const emailSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/));

export type CreatePartnerInput = { businessName: unknown; email: unknown; emailVerified: unknown; actorUserId: string };

/** A loggable label for a failed save, with no personal data in it. */
function errorCode(e: unknown): string {
  const cause = e instanceof Error ? (e.cause as { code?: unknown } | undefined) : undefined;
  if (cause && typeof cause.code === "string") return `postgres ${cause.code}`;
  return e instanceof Error ? e.name : "unknown error";
}

/** Lowercased, trimmed, single spaced: the form a duplicate name is compared in. */
const nameKey = sql`regexp_replace(lower(trim(${partners.businessName})), '\\s+', ' ', 'g')`;

/** Any user already on this email: a partner, a staff account or any other account. */
async function findByEmail(db: Database, email: string): Promise<{ error: string; existing: ExistingRecord } | null> {
  const [user] = await db.select({ id: users.id, role: users.role, name: users.name }).from(users).where(eq(users.email, email));
  // A staff email with no account yet would become an admin on first sign in.
  const staffRefusal = {
    error: "That email belongs to a staff account. Use the partner's own email. Nothing was created.",
    existing: { kind: "account" as const, id: user?.id ?? "", name: "Staff account", href: "/admin/partners" },
  };
  if (!user) return adminEmails.includes(email) ? staffRefusal : null;
  const [p] = await db.select({ id: partners.id, name: partners.businessName }).from(partners).where(eq(partners.userId, user.id));
  if (p) {
    return {
      error: `A partner with this email already exists: ${p.name}. Nothing was created.`,
      existing: { kind: "partner", id: p.id, name: p.name, href: `/admin/partners/${p.id}` },
    };
  }
  if (user.role === "admin" || adminEmails.includes(email)) return staffRefusal;
  return {
    error: "That email already has an account on the store. Nothing was created and nothing was merged.",
    existing: { kind: "account", id: user.id, name: user.name || "Existing account", href: `/admin/customers/${user.id}` },
  };
}

async function findExisting(db: Database, businessName: string, email: string | null): Promise<{ error: string; existing: ExistingRecord } | null> {
  if (email) {
    const byEmail = await findByEmail(db, email);
    if (byEmail) return byEmail;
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
  const name = nameSchema.safeParse(typeof input.businessName === "string" ? input.businessName : "");
  if (!name.success) return { ok: false, error: "Enter the partner's business or display name, 2 to 120 characters." };
  const businessName = name.data;
  const rawEmail = typeof input.email === "string" ? input.email.trim() : "";
  let email: string | null = null;
  if (rawEmail) {
    const e = emailSchema.safeParse(rawEmail);
    if (!e.success) return { ok: false, error: "Enter a valid contact email for the partner, or leave it empty." };
    // The tick is only asked for when an email is entered.
    if (input.emailVerified !== true) return { ok: false, error: "Tick the box to confirm you have verified this email with the partner." };
    email = e.data;
  }

  const dup = await findExisting(db, businessName, email);
  if (dup) return { ok: false, ...dup };

  try {
    const partnerId = await db.transaction(async (tx) => {
      // Name-only: no user row at all, so no login identity exists.
      const userId = email
        ? (await tx.insert(users).values({ email, name: businessName, role: "partner" }).returning({ id: users.id }))[0].id
        : null;
      const [p] = await tx
        .insert(partners)
        .values({
          userId,
          businessName,
          status: "approved",
          commissionRateBps: null,
          approvedAt: new Date(),
          notes: email
            ? "Created by an admin, not from an application. Contact email confirmed by the admin."
            : "Created by an admin, not from an application. No contact email on file, so no login.",
        })
        .returning({ id: partners.id });
      return p.id;
    });
    return { ok: true, partnerId, businessName };
  } catch (e) {
    // Two saves racing on the same email: the unique email wins, the second is a duplicate.
    const dupAfter = await findExisting(db, businessName, email);
    if (dupAfter) return { ok: false, ...dupAfter };
    // Never the message: drizzle puts the query params (the email) in it.
    console.error("[partner create] failed:", errorCode(e));
    return { ok: false, error: "The partner could not be saved. Try again." };
  }
}

export type LinkContactInput = { partnerId: string; email: unknown; emailVerified: unknown };
export type LinkContactResult = { ok: true; partnerId: string } | { ok: false; error: string; existing?: ExistingRecord };

/**
 * Link a genuine, admin-verified contact email to a name-only partner. Same
 * email checks as Create partner: an email already on any account (partner,
 * staff, customer, affiliate) is refused and never merged or promoted. The
 * partner keeps its id, so its payment links, bulk orders and history are
 * untouched; only partners.user_id is filled in. After this the partner is
 * exactly like one created with an email.
 */
export async function linkPartnerContactEmail(db: Database, input: LinkContactInput): Promise<LinkContactResult> {
  const e = emailSchema.safeParse(typeof input.email === "string" ? input.email : "");
  if (!e.success) return { ok: false, error: "Enter a valid contact email for the partner." };
  if (input.emailVerified !== true) return { ok: false, error: "Tick the box to confirm you have verified this email with the partner." };
  const email = e.data;
  const [partner] = await db
    .select({ id: partners.id, userId: partners.userId, businessName: partners.businessName })
    .from(partners)
    .where(eq(partners.id, input.partnerId));
  if (!partner) return { ok: false, error: "That partner no longer exists." };
  if (partner.userId) return { ok: false, error: "This partner already has a contact email. Nothing was changed." };

  const dup = await findByEmail(db, email);
  if (dup) return { ok: false, error: dup.error.replace("Nothing was created", "Nothing was linked"), existing: dup.existing };

  try {
    const linked = await db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({ email, name: partner.businessName, role: "partner" }).returning({ id: users.id });
      const rows = await tx
        .update(partners)
        .set({ userId: user.id })
        .where(and(eq(partners.id, partner.id), isNull(partners.userId)))
        .returning({ id: partners.id });
      // Someone else linked an email first: undo this user, change nothing.
      if (!rows.length) throw new Error("already linked");
      return true;
    });
    if (linked) return { ok: true, partnerId: partner.id };
  } catch (err) {
    const dupAfter = await findByEmail(db, email);
    if (dupAfter) return { ok: false, error: dupAfter.error.replace("Nothing was created", "Nothing was linked"), existing: dupAfter.existing };
    if (err instanceof Error && err.message === "already linked") {
      return { ok: false, error: "This partner already has a contact email. Nothing was changed." };
    }
    console.error("[partner link email] failed:", errorCode(err));
  }
  return { ok: false, error: "The email could not be linked. Try again." };
}
