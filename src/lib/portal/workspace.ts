import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountSlots, bulkPaymentLinks, bulkSales, partners, portalUnitNotes, products, unitDistributions } from "@/lib/db/schema";
import { perAccountWarranty, warrantyEndsAt } from "@/lib/inventory/slots";
import { effectiveState, type SendState } from "@/lib/delivery/state";
import { brandFor, type PortalBrand } from "./brand";
import type { PortalViewer } from "./sessions";

/**
 * The partner workspace: the organization's own wholesale orders and the
 * units on them. Every query is scoped by `viewer.partnerId` (from the
 * session) through the payment link's stored partner id, and names its
 * columns explicitly. Nothing here selects stock credentials, supplier,
 * unit cost, profit, internal notes, the admin's recipient text or anything
 * from another organization.
 */

export type PortalOrderStatus = "unpaid" | "paid" | "expired" | "cancelled" | "payment_review";

export const ORDER_STATUS_LABEL: Record<PortalOrderStatus, string> = {
  unpaid: "Awaiting payment",
  paid: "Paid",
  expired: "Expired, not paid",
  cancelled: "Cancelled",
  payment_review: "Payment being checked",
};

export type PortalOrder = {
  id: string;
  ref: string;
  product: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  status: PortalOrderStatus;
  statusLabel: string;
  createdAt: Date;
  paidAt: Date | null;
  /** Unpaid and not expired only: the private payment page for this order. */
  payPath: string | null;
  received: number;
  waiting: number;
};

export type UnitStatus = "sourcing" | "ready" | "received" | "distributed" | "replaced";

export const UNIT_STATUS_LABEL: Record<UnitStatus, string> = {
  sourcing: "Being sourced",
  ready: "Ready, awaiting handover",
  received: "Received",
  distributed: "Distributed",
  replaced: "Replaced",
};

export type PortalUnit = {
  id: string;
  orderRef: string;
  orderId: string;
  product: string;
  position: number;
  status: UnitStatus;
  statusLabel: string;
  /** The owner's verified handover to the organization. */
  receivedAt: Date | null;
  /** The organization's own record of handing it on. */
  distributedAt: Date | null;
  warrantyEndsAt: Date | null;
  /** True when this order uses the per-unit warranty (newer orders). */
  perUnitWarranty: boolean;
  replacementFor: number | null;
  replacedBy: number | null;
  studentRef: string | null;
  notes: string | null;
  /** The latest send to a student's ticket, if the unit was ever sent. Claimed means distributed; notified does not. */
  delivery: { state: SendState; student: string; notifiedAt: Date | null; claimedAt: Date | null } | null;
};

/** Pure: a unit's status from its own facts. */
export function unitStatus(u: {
  hasStock: boolean;
  receivedAt: Date | null;
  distributedAt: Date | null;
  replaced: boolean;
}): UnitStatus {
  if (u.replaced) return "replaced";
  if (u.receivedAt && u.distributedAt) return "distributed";
  if (u.receivedAt) return "received";
  if (u.hasStock) return "ready";
  return "sourcing";
}

/** Units whose sign-in details a member can open: handed over and not replaced. */
export const unitDetailsReady = (status: string) => status === "received" || status === "distributed";

async function ownLinkOrders(db: Database, partnerId: string) {
  return db
    .select({
      id: bulkSales.id,
      ref: bulkPaymentLinks.orderCode,
      product: products.name,
      quantity: bulkPaymentLinks.quantity,
      unitPriceCents: bulkPaymentLinks.unitPriceCents,
      totalCents: bulkPaymentLinks.totalCents,
      status: bulkSales.paymentStatus,
      createdAt: bulkPaymentLinks.createdAt,
      paidAt: bulkPaymentLinks.paidAt,
      expiresAt: bulkPaymentLinks.expiresAt,
      token: bulkPaymentLinks.token,
    })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .innerJoin(products, eq(products.id, bulkPaymentLinks.productId))
    .where(eq(bulkPaymentLinks.partnerId, partnerId))
    .orderBy(desc(bulkPaymentLinks.createdAt));
}

async function slotsFor(db: Database, orderIds: string[]) {
  if (orderIds.length === 0) return [];
  return db
    .select({
      id: accountSlots.id,
      bulkSaleId: accountSlots.bulkSaleId,
      position: accountSlots.position,
      hasStock: sql<boolean>`${accountSlots.stockAccountId} is not null`,
      receivedAt: accountSlots.deliveredAt,
      replacesSlotId: accountSlots.replacesSlotId,
      createdAt: accountSlots.createdAt,
    })
    .from(accountSlots)
    .where(inArray(accountSlots.bulkSaleId, orderIds))
    .orderBy(asc(accountSlots.position), asc(accountSlots.createdAt));
}

export async function portalWorkspace(db: Database, viewer: PortalViewer, now: Date = new Date()) {
  const [orders, [brandRow]] = await Promise.all([
    ownLinkOrders(db, viewer.partnerId),
    db.select({ brand: partners.portalBrand }).from(partners).where(eq(partners.id, viewer.partnerId)),
  ]);

  const paidIds = orders.filter((o) => o.status === "paid").map((o) => o.id);
  const [slots, notes, sends] = await Promise.all([
    slotsFor(db, paidIds),
    db
      .select({
        slotId: portalUnitNotes.slotId,
        studentRef: portalUnitNotes.studentRef,
        notes: portalUnitNotes.notes,
        distributedAt: portalUnitNotes.distributedAt,
      })
      .from(portalUnitNotes)
      .where(eq(portalUnitNotes.partnerId, viewer.partnerId)),
    db
      .select({
        slotId: unitDistributions.slotId,
        state: unitDistributions.state,
        expiresAt: unitDistributions.expiresAt,
        student: unitDistributions.recipientName,
        notifiedAt: unitDistributions.notifiedAt,
        claimedAt: unitDistributions.claimedAt,
      })
      .from(unitDistributions)
      .where(eq(unitDistributions.partnerId, viewer.partnerId))
      .orderBy(asc(unitDistributions.createdAt), asc(unitDistributions.id)),
  ]);
  const sendBy = new Map(sends.map((x) => [x.slotId, x]));
  const noteBy = new Map(notes.map((n) => [n.slotId, n]));
  const orderBy = new Map(orders.map((o) => [o.id, o]));
  const slotById = new Map(slots.map((s) => [s.id, s]));
  const replacedBy = new Map<string, string>();
  for (const s of slots) if (s.replacesSlotId) replacedBy.set(s.replacesSlotId, s.id);

  // Number the original units 1..n per order and give each replacement the
  // number of the unit it replaces, so the partner sees "Unit 3, replacement".
  const unitNo = new Map<string, number>();
  for (const o of paidIds) {
    let n = 0;
    for (const s of slots) if (s.bulkSaleId === o && !s.replacesSlotId) unitNo.set(s.id, ++n);
  }
  const rootOf = (id: string): string => {
    let cur = slotById.get(id);
    const seen = new Set<string>();
    while (cur?.replacesSlotId && slotById.has(cur.replacesSlotId) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = slotById.get(cur.replacesSlotId);
    }
    return cur?.id ?? id;
  };

  const units: PortalUnit[] = slots.map((s) => {
    const o = orderBy.get(s.bulkSaleId!)!;
    const n = noteBy.get(s.id);
    const sent = sendBy.get(s.id);
    const distributedAt = sent?.claimedAt ?? n?.distributedAt ?? null;
    const root = rootOf(s.id);
    const rootSlot = slotById.get(root);
    const perUnit = perAccountWarranty(o.createdAt);
    // Replacements keep the original unit's warranty end.
    const warrantyStart = s.replacesSlotId ? rootSlot?.receivedAt ?? null : s.receivedAt;
    const status = unitStatus({
      hasStock: Boolean(s.hasStock),
      receivedAt: s.receivedAt,
      distributedAt,
      replaced: replacedBy.has(s.id),
    });
    return {
      id: s.id,
      orderRef: o.ref,
      orderId: o.id,
      product: o.product,
      position: unitNo.get(root) ?? s.position,
      status,
      statusLabel: UNIT_STATUS_LABEL[status],
      receivedAt: s.receivedAt,
      distributedAt,
      warrantyEndsAt: perUnit ? warrantyEndsAt(warrantyStart) : null,
      perUnitWarranty: perUnit,
      replacementFor: s.replacesSlotId ? unitNo.get(root) ?? null : null,
      replacedBy: replacedBy.has(s.id) ? unitNo.get(root) ?? null : null,
      studentRef: n?.studentRef ?? null,
      notes: n?.notes ?? null,
      delivery: sent ? { state: effectiveState(sent, now), student: sent.student, notifiedAt: sent.notifiedAt, claimedAt: sent.claimedAt } : null,
    };
  });

  const portalOrders: PortalOrder[] = orders.map((o) => {
    const status = (o.status ?? "unpaid") as PortalOrderStatus;
    const mine = units.filter((u) => u.orderId === o.id && u.replacementFor === null);
    const received = mine.filter((u) => u.receivedAt).length;
    const payable = status === "unpaid" && o.expiresAt.getTime() > now.getTime();
    return {
      id: o.id,
      ref: o.ref,
      product: o.product,
      quantity: o.quantity,
      unitPriceCents: o.unitPriceCents,
      totalCents: o.totalCents,
      status,
      statusLabel: ORDER_STATUS_LABEL[status],
      createdAt: o.createdAt,
      paidAt: o.paidAt,
      payPath: payable ? `/pay/w/${o.token}` : null,
      received,
      waiting: status === "paid" ? Math.max(0, o.quantity - received) : 0,
    };
  });

  const paid = portalOrders.filter((o) => o.status === "paid");
  const summary = {
    paidOrders: paid.length,
    paidUnits: paid.reduce((t, o) => t + o.quantity, 0),
    paidCents: paid.reduce((t, o) => t + o.totalCents, 0),
    received: paid.reduce((t, o) => t + o.received, 0),
    waiting: paid.reduce((t, o) => t + o.waiting, 0),
    distributed: units.filter((u) => u.status === "distributed").length,
    /** Told in their ticket, not opened yet. Counted apart from distributed. */
    notified: units.filter((u) => u.delivery?.state === "notified" && u.status !== "replaced").length,
    awaitingPayment: portalOrders.filter((o) => o.payPath).length,
  };

  const brand: PortalBrand = brandFor(brandRow?.brand, viewer.businessName);
  return { orders: portalOrders, units, summary, brand };
}

/** The unit, only if it is on one of this organization's paid orders. */
export async function ownUnit(db: Database, partnerId: string, slotId: string) {
  const [row] = await db
    .select({ id: accountSlots.id, receivedAt: accountSlots.deliveredAt })
    .from(accountSlots)
    .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
    .where(and(eq(accountSlots.id, slotId), eq(bulkPaymentLinks.partnerId, partnerId), eq(bulkSales.paymentStatus, "paid")));
  return row ?? null;
}
