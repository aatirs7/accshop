import { and, asc, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountSlots, bulkPaymentLinks, deliverables, orders, products, stockAccounts, suppliers as supplierTable, warrantyClaims } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { isOverdue } from "@/lib/admin/dashboard";
import { allOrderRows } from "@/lib/admin/orders-view";
import { availableStock } from "@/lib/inventory/store";
import { shopToday } from "@/lib/orders/status";
import { listPurchaseOrders } from "@/lib/purchasing/store";
import { planFulfillment, type Need, type Plan } from "./plan";

/** Off until the owner has looked at the preview. Even when on, the page only reads. */
export const fulfillmentViewOn = () => env.FULFILLMENT_VIEW === "on";

export type Late = { id: string; ref: string; supplier: string; due: number; expectedOn: string | null; late: boolean };
export type Asked = { id: string; ref: string; href: string; at: Date; product: string; canReplace: boolean };
export type FulfillmentView = {
  plan: Plan;
  names: Record<string, string>;
  /** On order with suppliers, for any product: a purchase order does not name one. */
  onOrder: number;
  toCheck: number;
  suppliers: Late[];
  claims: Asked[];
};

export async function fulfillmentView(db: Database, now: Date = new Date()): Promise<FulfillmentView> {
  const today = shopToday(now);
  const rows = (await allOrderRows(db, now)).filter((r) => (r.outstanding ?? 0) > 0);
  const siteIds = rows.filter((r) => r.type === "site").map((r) => r.id);
  const bulkIds = rows.filter((r) => r.type === "link" || r.type === "bulk").map((r) => r.id);
  const manualIds = rows.filter((r) => r.type === "manual").map((r) => r.id);

  const [siteProducts, linkProducts, siteHeld, bulkHeld, manualHeld, stock, names, supplierNames, check, pos, claims] = await Promise.all([
    siteIds.length ? db.select({ id: orders.id, productId: orders.productId }).from(orders).where(inArray(orders.id, siteIds)) : [],
    bulkIds.length ? db.select({ id: bulkPaymentLinks.bulkSaleId, productId: bulkPaymentLinks.productId }).from(bulkPaymentLinks).where(inArray(bulkPaymentLinks.bulkSaleId, bulkIds)) : [],
    // A site order's account counts as held once stock is on it and it is not handed over.
    siteIds.length
      ? db
          .select({ id: deliverables.orderId, n: count() })
          .from(accountSlots)
          .innerJoin(deliverables, eq(deliverables.id, accountSlots.deliverableId))
          .where(and(inArray(deliverables.orderId, siteIds), isNotNull(accountSlots.stockAccountId), isNull(deliverables.replacesDeliverableId), inArray(deliverables.status, ["pending", "ready"])))
          .groupBy(deliverables.orderId)
      : [],
    bulkIds.length ? heldBy(db, "bulk", bulkIds) : [],
    manualIds.length ? heldBy(db, "manual", manualIds) : [],
    db.select({ id: stockAccounts.productId, n: count() }).from(stockAccounts).where(availableStock).groupBy(stockAccounts.productId),
    db.select({ id: products.id, name: products.name }).from(products),
    db.select({ id: supplierTable.id, name: supplierTable.name }).from(supplierTable),
    db.select({ n: count() }).from(stockAccounts).where(and(eq(stockAccounts.used, false), eq(stockAccounts.reviewStatus, "pending"))),
    listPurchaseOrders(db, { limit: 500 }),
    db
      .select({ id: warrantyClaims.id, at: warrantyClaims.createdAt, ref: orders.orderCode, productId: orders.productId, replaces: deliverables.replacesDeliverableId })
      .from(warrantyClaims)
      .innerJoin(orders, eq(orders.id, warrantyClaims.orderId))
      .innerJoin(deliverables, eq(deliverables.id, warrantyClaims.deliverableId))
      .where(inArray(warrantyClaims.status, ["open", "in_review"]))
      .orderBy(asc(warrantyClaims.createdAt), asc(warrantyClaims.id)),
  ]);

  const productOf = new Map([...siteProducts, ...linkProducts].map((r) => [r.id, r.productId]));
  const held = new Map([...siteHeld, ...bulkHeld, ...manualHeld].map((r) => [r.id, Number(r.n)]));
  const needs: Need[] = rows.map((r) => ({
    key: r.key,
    ref: r.ref || "Entered by hand",
    who: r.who,
    href: r.href,
    paidAt: r.at,
    productId: productOf.get(r.id) ?? null,
    waiting: r.outstanding ?? 0,
    held: held.get(r.id) ?? 0,
  }));
  const nameOf = Object.fromEntries(names.map((p) => [p.id, p.name]));
  const supplierName = new Map(supplierNames.map((x) => [x.id, x.name]));
  const open = pos.filter((p) => !p.po.isTest && (p.status === "ordered" || p.status === "partial") && p.figures.unitsOwed > 0);
  const suppliers = open
    .map((p) => ({ id: p.po.id, ref: p.po.reference, supplier: supplierName.get(p.po.supplierId) ?? "Supplier", due: p.figures.unitsOwed, expectedOn: p.po.expectedOn, late: isOverdue(p, today) }))
    .sort((a, b) => Number(b.late) - Number(a.late) || (a.expectedOn ?? "9999").localeCompare(b.expectedOn ?? "9999") || (a.id < b.id ? -1 : 1));
  return {
    plan: planFulfillment(needs, new Map(stock.map((s) => [s.id, Number(s.n)]))),
    names: nameOf,
    onOrder: open.reduce((t, p) => t + p.figures.unitsOwed, 0),
    toCheck: Number(check[0]?.n ?? 0),
    suppliers,
    // One replacement per original: an account that is itself a replacement has had its one.
    claims: claims.map((c) => ({ id: c.id, ref: c.ref, href: "/admin/claims", at: c.at, product: nameOf[c.productId] ?? "Account", canReplace: c.replaces === null })),
  };
}

function heldBy(db: Database, kind: "bulk" | "manual", ids: string[]) {
  const col = kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId;
  return db
    .select({ id: col, n: count() })
    .from(accountSlots)
    .where(and(inArray(col, ids), isNotNull(accountSlots.stockAccountId), isNull(accountSlots.deliveredAt), isNull(accountSlots.replacesSlotId)))
    .groupBy(col);
}

/** Invented orders for the preview. They run through the same plan as real ones. */
export function sampleView(now: Date): FulfillmentView {
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const day = (d: number) => ago(d).toISOString().slice(0, 10);
  const need = (n: number, who: string, productId: string | null, waiting: number, held: number, days: number): Need => ({ key: `sample:${n}`, ref: `SAMPLE-${n}`, who, href: "", paidAt: ago(days), productId, waiting, held });
  return {
    plan: planFulfillment(
      [need(1, "Harbor Course", "a", 5, 2, 6), need(2, "Jamie Fields", "a", 1, 0, 5), need(3, "Northside Academy", "a", 8, 0, 4), need(4, "Robin Hale", "b", 1, 1, 3), need(5, "Lakeview Mentors", "a", 10, 0, 1), need(6, "Morgan Reyes", null, 2, 0, 1)],
      new Map([["a", 6], ["b", 3]]),
    ),
    names: { a: "Established account", b: "Starter account" },
    onOrder: 9,
    toCheck: 2,
    suppliers: [
      { id: "s1", ref: "PO-SAMPLE-1", supplier: "Sample supplier", due: 6, expectedOn: day(3), late: true },
      { id: "s2", ref: "PO-SAMPLE-2", supplier: "Second supplier", due: 3, expectedOn: null, late: false },
    ],
    claims: [
      { id: "c1", ref: "SAMPLE-7", href: "", at: ago(2), product: "Established account", canReplace: true },
      { id: "c2", ref: "SAMPLE-8", href: "", at: ago(1), product: "Established account", canReplace: false },
    ],
  };
}
