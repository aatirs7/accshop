import { and, count, eq, gt, inArray, isNotNull, isNull, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@/lib/db";
import { accountSlots, bulkPaymentLinks, bulkSales, partnerMembers, partners, portalAuditEvents, stockAccounts, unitClaimSessions, unitDistributions } from "@/lib/db/schema";
import { decryptCredential } from "@/lib/crypto/credentials";
import { readStockField } from "@/lib/inventory/intake";
import { CLAIM_OPENS_PER_HOUR, REACCESS_WINDOW_MS } from "@/lib/delivery/config";
import { signInSteps, stockFieldsFor, type SecretField } from "@/lib/inventory/shared";
import { portalAudit } from "./audit";
import { portalCan } from "./permissions";
import type { PortalViewer } from "./sessions";

/**
 * The only place the portal reads an account's sign-in details, and only for
 * one unit at a time. The workspace, its tables, its exports and the owner's
 * preview never call this and never carry a value.
 *
 * A unit's details open only when, at that moment, in one query:
 * - the asking person is still an active member of the organization, the
 *   organization is approved and its portal is open;
 * - the unit is on that organization's own payment link order;
 * - that order is paid;
 * - the owner recorded the handover, with an account assigned;
 * - the unit was not replaced (its replacement opens instead);
 * - no student has opened it (after that it is theirs; the history stays).
 * Anything else gets the same answer as a unit that doesn't exist.
 *
 * A student opens their unit through `openUnitForStudent` below, with rules of
 * its own. Both are here so this stays the one place where a value is read.
 */

export const UNIT_OPENS_PER_HOUR = 60;
const REFUSED = "That unit's details aren't available.";

export type UnitDetail = { field: SecretField; label: string; value: string };
export type UnitDetailsResult = { ok: true; fields: UnitDetail[] } | { ok: false; error: string };

const replacementSlot = alias(accountSlots, "replacement_slot");

/** What must be true of the unit itself, whoever is asking. */
function openableUnit(db: Database, slotId: string) {
  return and(
    eq(accountSlots.id, slotId),
    eq(bulkSales.paymentStatus, "paid"),
    isNotNull(accountSlots.deliveredAt),
    eq(partners.status, "approved"),
    isNotNull(partners.portalEnabledAt),
    notExists(db.select({ id: replacementSlot.id }).from(replacementSlot).where(eq(replacementSlot.replacesSlotId, accountSlots.id))),
  );
}

/** Every condition above. Used for the page (no secret columns) and for the read itself. */
export function allowedUnit(db: Database, viewer: Pick<PortalViewer, "partnerId" | "memberId">, slotId: string) {
  return and(
    openableUnit(db, slotId),
    eq(bulkPaymentLinks.partnerId, viewer.partnerId),
    eq(partnerMembers.id, viewer.memberId),
    eq(partnerMembers.partnerId, viewer.partnerId),
    eq(partnerMembers.status, "active"),
    notExists(
      db
        .select({ id: unitDistributions.id })
        .from(unitDistributions)
        .where(and(eq(unitDistributions.slotId, accountSlots.id), isNotNull(unitDistributions.claimedAt))),
    ),
  );
}

/** What the unit page shows before anything is opened: which fields exist and how to sign in. Never a value. */
export async function unitDetailsShape(db: Database, viewer: PortalViewer, slotId: string) {
  if (!portalCan(viewer, "view_unit_details")) return null;
  const [row] = await db
    .select({ reviewStatus: stockAccounts.reviewStatus, contactKind: stockAccounts.contactKind, codeMethod: stockAccounts.codeMethod })
    .from(accountSlots)
    .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
    .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
    .innerJoin(partnerMembers, eq(partnerMembers.partnerId, partners.id))
    .innerJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
    .where(allowedUnit(db, viewer, slotId));
  if (!row) return null;
  return {
    fields: stockFieldsFor(row).map(({ field, label }) => ({ field, label })),
    contactKind: row.contactKind ?? (row.reviewStatus === "legacy_unverified" ? "email" : null),
    codeMethod: row.codeMethod,
  };
}

/**
 * Opens one unit's details for one member. The audit row (who, which unit,
 * which field names, never a value) is written before the values are
 * returned; if it can't be written, nothing is returned.
 */
export async function openUnitDetails(db: Database, viewer: PortalViewer, slotId: unknown, now: Date = new Date()): Promise<UnitDetailsResult> {
  if (!portalCan(viewer, "view_unit_details")) return { ok: false, error: "Not allowed." };
  if (typeof slotId !== "string" || !slotId || slotId.length > 64) return { ok: false, error: REFUSED };

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        slotId: accountSlots.id,
        id: stockAccounts.id,
        ciphertext: stockAccounts.ciphertext,
        iv: stockAccounts.iv,
        authTag: stockAccounts.authTag,
        keyVersion: stockAccounts.keyVersion,
        reviewStatus: stockAccounts.reviewStatus,
        contactKind: stockAccounts.contactKind,
        codeMethod: stockAccounts.codeMethod,
      })
      .from(accountSlots)
      .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
      .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
      .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
      .innerJoin(partnerMembers, eq(partnerMembers.partnerId, partners.id))
      .innerJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
      .where(allowedUnit(db, viewer, slotId))
      // Holds the membership still, so a removal at the same instant is either
      // seen here or waits until this open is on record.
      .for("share", { of: partnerMembers });
    if (!row) return { ok: false as const, error: REFUSED };

    const [{ n }] = await tx
      .select({ n: count() })
      .from(portalAuditEvents)
      .where(
        and(
          eq(portalAuditEvents.actorMemberId, viewer.memberId),
          eq(portalAuditEvents.action, "unit.details_opened"),
          gt(portalAuditEvents.createdAt, new Date(now.getTime() - 60 * 60 * 1000)),
        ),
      );
    if (Number(n) >= UNIT_OPENS_PER_HOUR) return { ok: false as const, error: "You've opened a lot of units in the last hour. Try again later." };

    const fields: UnitDetail[] = [];
    try {
      const payload = decryptCredential(row, row.id);
      for (const f of stockFieldsFor(row)) {
        const value = readStockField(payload, f.field);
        if (value != null) fields.push({ field: f.field, label: f.label, value });
      }
    } catch {
      return { ok: false as const, error: "These details can't be opened right now. Ask ACCSHOPP." };
    }
    if (!fields.length) return { ok: false as const, error: REFUSED };

    await portalAudit(tx, {
      partnerId: viewer.partnerId,
      actor: { kind: "member", memberId: viewer.memberId },
      action: "unit.details_opened",
      entityType: "unit",
      entityId: row.slotId,
      metadata: { fields: fields.map((f) => f.field).join(",") },
    });
    return { ok: true as const, fields };
  });
}

export type StudentRefusal = "signin" | "wrong" | "expired" | "ended" | "closed" | "unavailable" | "limit";
export type StudentOpenResult =
  | { ok: true; first: boolean; fields: UnitDetail[]; steps: string[]; accessEndsAt: Date }
  | { ok: false; reason: StudentRefusal };

/**
 * Opens one unit for the student it was sent to. In one transaction, with the
 * unit and the send held still: the Discord sign-in is live and belongs to
 * this very send, it is the chosen person, the send still stands, and the unit
 * is paid, handed over, not replaced and still holds the same account. The
 * first opening records the claim. The claim, its audit row and the values
 * stand or fall together, so nobody is recorded as having opened a unit they
 * did not see, and nobody sees one without the record.
 */
export async function openUnitForStudent(
  db: Database,
  input: { noticeTokenHash: string; sessionTokenHash: string },
  now: Date = new Date(),
): Promise<StudentOpenResult> {
  const no = (reason: StudentRefusal) => ({ ok: false as const, reason });
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ id: unitDistributions.id, slotId: unitDistributions.slotId }).from(unitDistributions).where(eq(unitDistributions.noticeTokenHash, input.noticeTokenHash));
    if (!found) return no("unavailable");
    // The unit first, then the send: a replacement or a revoke at the same instant is either seen here or waits.
    await tx.select({ id: accountSlots.id }).from(accountSlots).where(eq(accountSlots.id, found.slotId)).for("share");
    const [d] = await tx.select().from(unitDistributions).where(eq(unitDistributions.id, found.id)).for("update");

    const [who] = await tx
      .select({ discordUserId: unitClaimSessions.discordUserId, discordName: unitClaimSessions.discordName })
      .from(unitClaimSessions)
      .where(and(eq(unitClaimSessions.tokenHash, input.sessionTokenHash), eq(unitClaimSessions.distributionId, d.id), gt(unitClaimSessions.expiresAt, now)));
    if (!who) return no("signin");
    if (who.discordUserId !== d.recipientDiscordId) return no("wrong");

    const first = d.state === "notified" || d.state === "notifying";
    if (!first && d.state !== "claimed") return no(d.state === "expired" ? "expired" : "ended");
    if (first && d.expiresAt.getTime() <= now.getTime()) return no("expired");
    if (!first && d.accessEndsAt!.getTime() <= now.getTime()) return no("closed");

    const [row] = await tx
      .select({
        id: stockAccounts.id,
        ciphertext: stockAccounts.ciphertext,
        iv: stockAccounts.iv,
        authTag: stockAccounts.authTag,
        keyVersion: stockAccounts.keyVersion,
        reviewStatus: stockAccounts.reviewStatus,
        contactKind: stockAccounts.contactKind,
        codeMethod: stockAccounts.codeMethod,
      })
      .from(accountSlots)
      .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
      .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
      .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
      .innerJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
      .where(and(openableUnit(db, d.slotId), eq(bulkPaymentLinks.partnerId, d.partnerId), eq(stockAccounts.id, d.stockAccountId)));
    if (!row) return no("unavailable");

    const [{ n }] = await tx
      .select({ n: count() })
      .from(portalAuditEvents)
      .where(
        and(
          eq(portalAuditEvents.partnerId, d.partnerId),
          eq(portalAuditEvents.entityId, d.slotId),
          inArray(portalAuditEvents.action, ["unit.claimed", "unit.claim_reopened"]),
          gt(portalAuditEvents.createdAt, new Date(now.getTime() - 60 * 60 * 1000)),
        ),
      );
    if (Number(n) >= CLAIM_OPENS_PER_HOUR) return no("limit");

    const fields: UnitDetail[] = [];
    try {
      const payload = decryptCredential(row, row.id);
      for (const f of stockFieldsFor(row)) {
        const value = readStockField(payload, f.field);
        if (value != null) fields.push({ field: f.field, label: f.label, value });
      }
    } catch {
      return no("unavailable");
    }
    if (!fields.length) return no("unavailable");

    let accessEndsAt = d.accessEndsAt;
    if (first) {
      accessEndsAt = new Date(now.getTime() + REACCESS_WINDOW_MS);
      const [claimed] = await tx
        .update(unitDistributions)
        .set({ state: "claimed", claimedAt: now, claimedDiscordId: who.discordUserId, claimedName: who.discordName, accessEndsAt })
        .where(
          and(
            eq(unitDistributions.id, d.id),
            inArray(unitDistributions.state, ["notifying", "notified"]),
            eq(unitDistributions.recipientDiscordId, who.discordUserId),
            gt(unitDistributions.expiresAt, now),
            isNull(unitDistributions.claimedAt),
          ),
        )
        .returning({ id: unitDistributions.id });
      if (!claimed) return no("ended");
    }
    // Who the student is stays on the send itself; the shared activity log gets the event only.
    await portalAudit(tx, {
      partnerId: d.partnerId,
      actor: { kind: "system" },
      action: first ? "unit.claimed" : "unit.claim_reopened",
      entityType: "unit",
      entityId: d.slotId,
      metadata: { by: "student", distributionId: d.id, fields: fields.map((f) => f.field).join(",") },
    });
    return { ok: true as const, first, fields, steps: signInSteps(row.contactKind ?? (row.reviewStatus === "legacy_unverified" ? "email" : null), row.codeMethod), accessEndsAt: accessEndsAt! };
  });
}
