import { isPortalAccent } from "./brand";
import { and, asc, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/lib/db";
import { partnerMembers, partners, portalSessions, users } from "@/lib/db/schema";
import { adminEmails } from "@/lib/env";
import { portalAudit } from "./audit";

/**
 * Owner-side membership management. Only an admin adds or removes a member:
 * members can never invite anyone, and nothing here sends an email or a
 * message. Every change writes its portal audit row in the same transaction.
 */

export type MemberResult = { ok: true; memberId: string } | { ok: false; error: string };
export type PlainResult = { ok: true } | { ok: false; error: string };

const emailSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/));
const nameSchema = z
  .string()
  .transform((v) => v.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(2).max(80));

export const normalizeEmail = (v: unknown): string | null => {
  const r = emailSchema.safeParse(typeof v === "string" ? v : "");
  return r.success ? r.data : null;
};

export async function addPartnerMember(
  db: Database,
  input: { partnerId: string; email: unknown; displayName: unknown; confirmed: boolean; actorUserId: string },
): Promise<MemberResult> {
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, error: "Enter the member's own email address." };
  const name = nameSchema.safeParse(typeof input.displayName === "string" ? input.displayName : "");
  if (!name.success) return { ok: false, error: "Enter the member's name (2 to 80 characters)." };
  if (!input.confirmed) {
    return { ok: false, error: "Tick the box to confirm this person works with this partner and the email is their own." };
  }

  const [partner] = await db
    .select({ id: partners.id, status: partners.status })
    .from(partners)
    .where(eq(partners.id, input.partnerId));
  if (!partner) return { ok: false, error: "Partner not found." };
  if (partner.status !== "approved") return { ok: false, error: "Members can only be added to an approved partner." };

  // A staff email never becomes a portal member.
  if (adminEmails.includes(email)) return { ok: false, error: "That email belongs to a staff account. Use the member's own email." };
  const [staff] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), eq(users.role, "admin")));
  if (staff) return { ok: false, error: "That email belongs to a staff account. Use the member's own email." };

  const [existing] = await db
    .select({ id: partnerMembers.id, partnerId: partnerMembers.partnerId })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.email, email), eq(partnerMembers.status, "active")));
  if (existing) {
    return {
      ok: false,
      error:
        existing.partnerId === input.partnerId
          ? "That person is already a member of this partner."
          : "That email is already a member of another partner. One email can belong to one partner at a time.",
    };
  }

  try {
    const memberId = await db.transaction(async (tx) => {
      const [m] = await tx
        .insert(partnerMembers)
        .values({ partnerId: partner.id, email, displayName: name.data, addedByUserId: input.actorUserId })
        .returning({ id: partnerMembers.id });
      await portalAudit(tx, {
        partnerId: partner.id,
        actor: { kind: "admin", userId: input.actorUserId },
        action: "member.added",
        entityType: "partner_member",
        entityId: m.id,
      });
      return m.id;
    });
    return { ok: true, memberId };
  } catch (e) {
    // Two adds of the same email at the same instant: the unique index wins.
    const code = e instanceof Error ? (e.cause as { code?: string } | undefined)?.code : undefined;
    if (code === "23505") return { ok: false, error: "That email was just added as a member." };
    throw e;
  }
}

/** Remove a member: their membership ends and every device they use is signed out at once. */
export async function removePartnerMember(
  db: Database,
  input: { memberId: string; actorUserId: string; now?: Date },
): Promise<PlainResult> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [m] = await tx
      .update(partnerMembers)
      .set({ status: "removed", removedAt: now, removedByUserId: input.actorUserId })
      .where(and(eq(partnerMembers.id, input.memberId), eq(partnerMembers.status, "active")))
      .returning({ id: partnerMembers.id, partnerId: partnerMembers.partnerId });
    if (!m) return { ok: false as const, error: "That member was already removed." };
    const revoked = await tx
      .update(portalSessions)
      .set({ revokedAt: now, revokedReason: "member_removed" })
      .where(and(eq(portalSessions.memberId, m.id), isNull(portalSessions.revokedAt)))
      .returning({ id: portalSessions.id });
    await portalAudit(tx, {
      partnerId: m.partnerId,
      actor: { kind: "admin", userId: input.actorUserId },
      action: "member.removed",
      entityType: "partner_member",
      entityId: m.id,
      metadata: { sessionsRevoked: revoked.length },
    });
    return { ok: true as const };
  });
}

/** Sign a member out of every device without removing them. */
export async function revokeMemberSessions(
  db: Database,
  input: { memberId: string; actorUserId: string; now?: Date },
): Promise<PlainResult> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [m] = await tx
      .select({ id: partnerMembers.id, partnerId: partnerMembers.partnerId })
      .from(partnerMembers)
      .where(eq(partnerMembers.id, input.memberId));
    if (!m) return { ok: false as const, error: "Member not found." };
    const revoked = await tx
      .update(portalSessions)
      .set({ revokedAt: now, revokedReason: "admin_signed_out" })
      .where(and(eq(portalSessions.memberId, m.id), isNull(portalSessions.revokedAt)))
      .returning({ id: portalSessions.id });
    await portalAudit(tx, {
      partnerId: m.partnerId,
      actor: { kind: "admin", userId: input.actorUserId },
      action: "member.sessions_revoked",
      entityType: "partner_member",
      entityId: m.id,
      metadata: { sessionsRevoked: revoked.length },
    });
    return { ok: true as const };
  });
}

/** Open or close the portal for one organization (the pilot switch). */
export async function setPartnerPortal(
  db: Database,
  input: { partnerId: string; open: boolean; actorUserId: string; now?: Date },
): Promise<PlainResult> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [p] = await tx
      .update(partners)
      .set({ portalEnabledAt: input.open ? now : null })
      .where(
        and(
          eq(partners.id, input.partnerId),
          input.open ? isNull(partners.portalEnabledAt) : sql`${partners.portalEnabledAt} is not null`,
        ),
      )
      .returning({ id: partners.id });
    if (!p) return { ok: false as const, error: input.open ? "The portal is already open for this partner." : "The portal is already closed for this partner." };
    await portalAudit(tx, {
      partnerId: p.id,
      actor: { kind: "admin", userId: input.actorUserId },
      action: input.open ? "portal.opened" : "portal.closed",
      entityType: "partner",
      entityId: p.id,
    });
    return { ok: true as const };
  });
}

/** For the admin partner page: every member with their live device count. */
export async function adminMemberList(db: Database, partnerId: string, now = new Date()) {
  const rows = await db
    .select({
      id: partnerMembers.id,
      email: partnerMembers.email,
      displayName: partnerMembers.displayName,
      status: partnerMembers.status,
      addedAt: partnerMembers.addedAt,
      removedAt: partnerMembers.removedAt,
      lastSignInAt: partnerMembers.lastSignInAt,
    })
    .from(partnerMembers)
    .where(eq(partnerMembers.partnerId, partnerId))
    .orderBy(asc(partnerMembers.status), desc(partnerMembers.addedAt));
  const live = await db
    .select({ memberId: portalSessions.memberId, n: count() })
    .from(portalSessions)
    .innerJoin(partnerMembers, eq(partnerMembers.id, portalSessions.memberId))
    .where(and(eq(partnerMembers.partnerId, partnerId), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, now)))
    .groupBy(portalSessions.memberId);
  const devices = new Map(live.map((l) => [l.memberId, Number(l.n)]));
  return rows.map((r) => ({ ...r, liveDevices: devices.get(r.id) ?? 0 }));
}

/** Owner sets the portal's display name and accent for one organization. Audited. */
export async function setPartnerBrand(
  db: Database,
  input: { partnerId: string; displayName: unknown; accent: unknown; actorUserId: string },
): Promise<PlainResult> {
  const name = typeof input.displayName === "string" ? input.displayName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  if (name.length > 60) return { ok: false as const, error: "Keep the display name under 60 characters." };
  if (!isPortalAccent(input.accent)) return { ok: false as const, error: "Pick one of the listed colours." };
  return db.transaction(async (tx) => {
    const [p] = await tx
      .update(partners)
      .set({ portalBrand: { displayName: name || null, accent: input.accent } })
      .where(eq(partners.id, input.partnerId))
      .returning({ id: partners.id });
    if (!p) return { ok: false as const, error: "That partner no longer exists." };
    await portalAudit(tx, {
      partnerId: p.id,
      actor: { kind: "admin", userId: input.actorUserId },
      action: "portal.brand_set",
      entityType: "partner",
      entityId: p.id,
      metadata: { accent: String(input.accent), customName: Boolean(name) },
    });
    return { ok: true as const };
  });
}
