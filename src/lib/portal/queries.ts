import { and, asc, desc, eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerMembers, portalAuditEvents } from "@/lib/db/schema";
import type { PortalViewer } from "./sessions";

/**
 * Everything a portal page reads goes through here. Every query is scoped by
 * `viewer.partnerId` (from the session, never from the browser) and names its
 * columns explicitly. Nothing here selects partner notes, commission, supplier,
 * cost, stock or any other organization's rows.
 */

/** Active members of the viewer's own organization: names and join dates only. */
export async function portalTeam(db: Database, viewer: PortalViewer) {
  const rows = await db
    .select({ id: partnerMembers.id, displayName: partnerMembers.displayName, addedAt: partnerMembers.addedAt })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.partnerId, viewer.partnerId), eq(partnerMembers.status, "active")))
    .orderBy(asc(partnerMembers.addedAt));
  return rows.map((r) => ({ ...r, you: r.id === viewer.memberId }));
}

const ACTION_LABEL: Record<string, string> = {
  "member.added": "Member added",
  "member.removed": "Member removed",
  "member.sessions_revoked": "Signed out of all devices by ACCSHOPP",
  "portal.opened": "Portal opened",
  "portal.closed": "Portal closed",
  "session.signed_in": "Signed in",
  "session.signed_out": "Signed out",
  "session.revoked": "Signed out another device",
  "signin.code_sent": "Sign-in code sent",
  "signin.code_wrong": "Wrong sign-in code entered",
  "signin.code_throttled": "Too many sign-in codes asked for",
  "order.placed": "Placed an order",
  "unit.received": "Unit handed over by ACCSHOPP",
  "unit.details_opened": "Opened a unit's sign-in details",
  "unit.updated": "Updated a unit's details",
  "unit.student_selected": "Picked a student for a unit",
  "unit.student_notified": "Student notified in their ticket",
  "unit.send_failed": "Notice could not be sent",
  "unit.send_expired": "Unit not opened in time",
  "unit.send_revoked": "Stopped a unit's link",
  "unit.claimed": "Opened the unit for the first time",
  "unit.claim_reopened": "Opened the unit again",
  "portal.brand_set": "Portal name or colour changed by ACCSHOPP",
};

/**
 * The organization's own activity, newest first. Actor names come from the
 * organization's own member list; staff show as "ACCSHOPP". Metadata is not
 * shown, apart from the sign-in method.
 */
export async function portalActivity(db: Database, viewer: PortalViewer, limit = 50) {
  const [events, members] = await Promise.all([
    db
      .select({
        id: portalAuditEvents.id,
        actorKind: portalAuditEvents.actorKind,
        actorMemberId: portalAuditEvents.actorMemberId,
        action: portalAuditEvents.action,
        entityType: portalAuditEvents.entityType,
        entityId: portalAuditEvents.entityId,
        createdAt: portalAuditEvents.createdAt,
      })
      .from(portalAuditEvents)
      .where(eq(portalAuditEvents.partnerId, viewer.partnerId))
      .orderBy(desc(portalAuditEvents.createdAt), desc(portalAuditEvents.id))
      .limit(limit),
    db
      .select({ id: partnerMembers.id, displayName: partnerMembers.displayName })
      .from(partnerMembers)
      .where(eq(partnerMembers.partnerId, viewer.partnerId)),
  ]);
  const names = new Map(members.map((m) => [m.id, m.displayName]));
  return events.map((e) => {
    const subject = e.entityType === "partner_member" && e.entityId ? names.get(e.entityId) ?? null : null;
    const actor =
      e.actorKind === "admin"
        ? "ACCSHOPP"
        : e.actorKind === "member" && e.actorMemberId
          ? names.get(e.actorMemberId) ?? "A former member"
          : e.action.startsWith("unit.claim")
            ? "Student"
            : e.entityType === "unit"
              ? "Ticket delivery"
              : subject ?? "Sign-in";
    return {
      id: e.id,
      when: e.createdAt,
      actor,
      what: ACTION_LABEL[e.action] ?? "Activity",
      subject: e.actorKind === "admin" ? subject : null,
    };
  });
}
