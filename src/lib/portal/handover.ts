import { and, asc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountSlots, bulkPaymentLinks, bulkSales, partners, stockAccounts, suppliers } from "@/lib/db/schema";
import { assignStock, markAccountDelivered } from "@/lib/inventory/slots";
import { portalAudit } from "./audit";
import type { PortalViewer } from "./sessions";

/**
 * The owner's one action for a portal partner's unit: record the verified
 * handover. It goes through the existing canonical steps only (assign an
 * approved stock account to the order's slot, then mark that slot
 * delivered), so stock, cost, accounting and the warranty start work exactly
 * as they do from the order page. Nothing new is counted. The partner's own
 * onward distribution is a separate event they record in the portal.
 */

export type HandoverResult = { ok: true; already?: boolean } | { ok: false; error: string };

/** The slot, only if it belongs to a paid payment link order of this partner. */
async function partnerSlot(db: Database, partnerId: string, slotId: string) {
  const [row] = await db
    .select({ id: accountSlots.id, stockAccountId: accountSlots.stockAccountId, deliveredAt: accountSlots.deliveredAt, status: bulkSales.paymentStatus })
    .from(accountSlots)
    .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
    .where(and(eq(accountSlots.id, slotId), eq(bulkPaymentLinks.partnerId, partnerId)));
  return row ?? null;
}

export async function recordVerifiedHandover(
  db: Database,
  input: { partnerId: string; slotId: string; stockAccountId?: string | null; at: Date; actorUserId: string; requestKey?: string | null },
): Promise<HandoverResult> {
  const slot = await partnerSlot(db, input.partnerId, input.slotId);
  if (!slot) return { ok: false, error: "That unit isn't on this partner's orders." };
  if (slot.status !== "paid") return { ok: false, error: "This order isn't paid, so nothing can be handed over yet." };
  if (slot.deliveredAt) return { ok: true, already: true };

  if (!slot.stockAccountId) {
    if (!input.stockAccountId) return { ok: false, error: "Pick the verified stock account you're handing over." };
    const a = await assignStock(db, {
      ref: { slotId: slot.id },
      stockAccountId: input.stockAccountId,
      actorUserId: input.actorUserId,
      idempotencyKey: input.requestKey ? `handover:${input.requestKey}` : null,
    });
    if (!a.ok) return a;
  } else if (input.stockAccountId && input.stockAccountId !== slot.stockAccountId) {
    return { ok: false, error: "This unit already has a different stock account assigned. Unassign it on the order first if that's wrong." };
  }

  const d = await markAccountDelivered(db, { ref: { slotId: slot.id }, at: input.at });
  if (!d.ok) return d;
  if (!d.already) {
    await portalAudit(db, {
      partnerId: input.partnerId,
      actor: { kind: "admin", userId: input.actorUserId },
      action: "unit.received",
      entityType: "unit",
      entityId: slot.id,
    });
  }
  return { ok: true, already: Boolean(d.already) };
}

/** For the admin partner page: units on this partner's paid link orders still to hand over. */
export async function unitsAwaitingHandover(db: Database, partnerId: string) {
  return db
    .select({
      slotId: accountSlots.id,
      orderCode: bulkPaymentLinks.orderCode,
      position: accountSlots.position,
      hasStock: sql<boolean>`${accountSlots.stockAccountId} is not null`,
      productId: bulkPaymentLinks.productId,
      paidAt: bulkPaymentLinks.paidAt,
    })
    .from(accountSlots)
    .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
    .where(and(eq(bulkPaymentLinks.partnerId, partnerId), eq(bulkSales.paymentStatus, "paid"), isNull(accountSlots.deliveredAt)))
    .orderBy(asc(bulkPaymentLinks.paidAt), asc(accountSlots.position));
}

/** A read-only stand-in viewer, so the admin preview runs the exact portal queries. */
export async function previewViewer(db: Database, partnerId: string): Promise<PortalViewer | null> {
  const [p] = await db.select({ id: partners.id, name: partners.businessName }).from(partners).where(inArray(partners.id, [partnerId]));
  if (!p) return null;
  return { sessionId: "preview", memberId: "preview", partnerId: p.id, displayName: "Preview", businessName: p.name, role: "preview", trusted: false };
}

/** Verified, unused stock for one product, not in any slot. Hints only, never credentials. */
export async function handoverStockOptions(db: Database, productIds: string[]) {
  if (productIds.length === 0) return [];
  return db
    .select({ id: stockAccounts.id, productId: stockAccounts.productId, hint: stockAccounts.fingerprint, supplierName: suppliers.name })
    .from(stockAccounts)
    .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
    .where(
      and(
        inArray(stockAccounts.productId, productIds),
        eq(stockAccounts.reviewStatus, "approved"),
        eq(stockAccounts.used, false),
        notExists(db.select({ x: sql`1` }).from(accountSlots).where(eq(accountSlots.stockAccountId, stockAccounts.id))),
      ),
    )
    .orderBy(asc(stockAccounts.createdAt))
    .limit(200);
}
