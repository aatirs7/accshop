import { and, count, eq, gt, isNotNull, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@/lib/db";
import { accountSlots, bulkPaymentLinks, bulkSales, partnerMembers, partners, portalAuditEvents, stockAccounts } from "@/lib/db/schema";
import { decryptCredential } from "@/lib/crypto/credentials";
import { readStockField } from "@/lib/inventory/intake";
import { stockFieldsFor, type SecretField } from "@/lib/inventory/shared";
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
 * - the unit was not replaced (its replacement opens instead).
 * Anything else gets the same answer as a unit that doesn't exist.
 */

export const UNIT_OPENS_PER_HOUR = 60;
const REFUSED = "That unit's details aren't available.";

export type UnitDetail = { field: SecretField; label: string; value: string };
export type UnitDetailsResult = { ok: true; fields: UnitDetail[] } | { ok: false; error: string };

const replacementSlot = alias(accountSlots, "replacement_slot");

/** Every condition above. Used for the page (no secret columns) and for the read itself. */
function allowedUnit(db: Database, viewer: PortalViewer, slotId: string) {
  return and(
    eq(accountSlots.id, slotId),
    eq(bulkPaymentLinks.partnerId, viewer.partnerId),
    eq(bulkSales.paymentStatus, "paid"),
    isNotNull(accountSlots.deliveredAt),
    eq(partnerMembers.id, viewer.memberId),
    eq(partnerMembers.partnerId, viewer.partnerId),
    eq(partnerMembers.status, "active"),
    eq(partners.status, "approved"),
    isNotNull(partners.portalEnabledAt),
    notExists(db.select({ id: replacementSlot.id }).from(replacementSlot).where(eq(replacementSlot.replacesSlotId, accountSlots.id))),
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
