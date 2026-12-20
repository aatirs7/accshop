import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerMembers, partners, portalSessions } from "@/lib/db/schema";
import { portalAudit, type Tx } from "./audit";
import { PORTAL_IDLE_MS, PORTAL_SESSION_MS, PORTAL_TRUSTED_SESSION_MS, portalOn } from "./config";

/**
 * Portal device sessions. The browser holds a random 32 byte token in an
 * http-only cookie; the database holds only its SHA-256. Every request
 * re-checks the session, the membership, the partner and the switches, so a
 * removal, a revoke, a suspension or closing the portal takes effect on the
 * very next request.
 */

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type PortalViewer = {
  sessionId: string;
  memberId: string;
  partnerId: string;
  displayName: string;
  businessName: string;
  role: string;
  trusted: boolean;
};

export async function createPortalSession(
  tx: Tx,
  input: { memberId: string; partnerId: string; trusted: boolean; deviceLabel: string; method: string; now: Date },
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(input.now.getTime() + (input.trusted ? PORTAL_TRUSTED_SESSION_MS : PORTAL_SESSION_MS));
  const [s] = await tx
    .insert(portalSessions)
    .values({
      memberId: input.memberId,
      tokenHash: hashToken(token),
      deviceLabel: input.deviceLabel.slice(0, 60),
      trusted: input.trusted,
      method: input.method,
      createdAt: input.now,
      lastSeenAt: input.now,
      expiresAt,
    })
    .returning({ id: portalSessions.id });
  await tx.update(partnerMembers).set({ lastSignInAt: input.now }).where(eq(partnerMembers.id, input.memberId));
  await portalAudit(tx, {
    partnerId: input.partnerId,
    actor: { kind: "member", memberId: input.memberId },
    action: "session.signed_in",
    entityType: "portal_session",
    entityId: s.id,
    metadata: { method: input.method, trusted: input.trusted },
  });
  return { token, sessionId: s.id, expiresAt };
}

/** A live session is unrevoked, unexpired and, on a trusted device, used within 14 days. */
export function sessionIsLive(s: { revokedAt: Date | null; expiresAt: Date; lastSeenAt: Date; trusted: boolean }, now: Date): boolean {
  if (s.revokedAt) return false;
  if (s.expiresAt.getTime() <= now.getTime()) return false;
  if (s.trusted && now.getTime() - s.lastSeenAt.getTime() > PORTAL_IDLE_MS) return false;
  return true;
}

/**
 * Who this cookie belongs to, or null. Null for: the portal switched off, no
 * or unknown token, a revoked, expired or idle session, a removed member, a
 * suspended partner, or a partner whose portal is closed.
 */
export async function resolvePortalSession(db: Database, token: string | null | undefined, now = new Date()): Promise<PortalViewer | null> {
  if (!portalOn() || !token || token.length > 200) return null;
  const [row] = await db
    .select({
      sessionId: portalSessions.id,
      revokedAt: portalSessions.revokedAt,
      expiresAt: portalSessions.expiresAt,
      lastSeenAt: portalSessions.lastSeenAt,
      trusted: portalSessions.trusted,
      memberId: partnerMembers.id,
      memberStatus: partnerMembers.status,
      displayName: partnerMembers.displayName,
      role: partnerMembers.role,
      partnerId: partners.id,
      partnerStatus: partners.status,
      portalEnabledAt: partners.portalEnabledAt,
      businessName: partners.businessName,
    })
    .from(portalSessions)
    .innerJoin(partnerMembers, eq(partnerMembers.id, portalSessions.memberId))
    .innerJoin(partners, eq(partners.id, partnerMembers.partnerId))
    .where(eq(portalSessions.tokenHash, hashToken(token)));
  if (!row) return null;
  if (!sessionIsLive(row, now)) return null;
  if (row.memberStatus !== "active" || row.partnerStatus !== "approved" || !row.portalEnabledAt) return null;

  // Keep "last used" roughly current without a write on every request.
  if (now.getTime() - row.lastSeenAt.getTime() > 5 * 60 * 1000) {
    await db.update(portalSessions).set({ lastSeenAt: now }).where(eq(portalSessions.id, row.sessionId));
  }
  return {
    sessionId: row.sessionId,
    memberId: row.memberId,
    partnerId: row.partnerId,
    displayName: row.displayName,
    businessName: row.businessName,
    role: row.role,
    trusted: row.trusted,
  };
}

/** Sign out one device. A member can only end their own sessions. */
export async function revokeOwnSession(
  db: Database,
  viewer: PortalViewer,
  sessionId: string,
  reason: "signed_out" | "revoked_by_member",
  now = new Date(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [s] = await tx
      .update(portalSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(and(eq(portalSessions.id, sessionId), eq(portalSessions.memberId, viewer.memberId), isNull(portalSessions.revokedAt)))
      .returning({ id: portalSessions.id });
    if (!s) return false;
    await portalAudit(tx, {
      partnerId: viewer.partnerId,
      actor: { kind: "member", memberId: viewer.memberId },
      action: reason === "signed_out" ? "session.signed_out" : "session.revoked",
      entityType: "portal_session",
      entityId: s.id,
    });
    return true;
  });
}

/** The signed-in member's own live devices, newest first. Never anyone else's. */
export async function ownDevices(db: Database, viewer: PortalViewer, now = new Date()) {
  const rows = await db
    .select({
      id: portalSessions.id,
      deviceLabel: portalSessions.deviceLabel,
      trusted: portalSessions.trusted,
      createdAt: portalSessions.createdAt,
      lastSeenAt: portalSessions.lastSeenAt,
      expiresAt: portalSessions.expiresAt,
      revokedAt: portalSessions.revokedAt,
    })
    .from(portalSessions)
    .where(and(eq(portalSessions.memberId, viewer.memberId), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, now)))
    .orderBy(desc(portalSessions.lastSeenAt));
  return rows.filter((r) => sessionIsLive(r, now)).map((r) => ({ ...r, current: r.id === viewer.sessionId }));
}
