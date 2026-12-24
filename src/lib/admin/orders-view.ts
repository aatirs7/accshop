import { and, desc, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountSlots,
  bulkPaymentLinks,
  bulkSales,
  deliverables,
  manualOrders,
  orders,
  partners,
  users,
} from "@/lib/db/schema";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";
import { NEW_ORDERS_FROM } from "@/lib/finance/reports";
import { dueAt } from "@/lib/delivery-window";
import { effectiveStatus, type WholesaleStatus } from "@/lib/wholesale/store";

/**
 * One list of every order, whatever way it came in: site orders, partner
 * payment links and orders entered by hand. Read only. Each row points at
 * the order's own existing page; nothing is copied or changed, and no
 * money figure is worked out here (amounts are the stored totals).
 */

export type OrderType = "site" | "link" | "bulk" | "manual";
export type StatusGroup = "paid" | "unpaid" | "review" | "closed";

export type OrderRow = {
  key: string;
  id: string;
  type: OrderType;
  ref: string;
  who: string;
  at: Date;
  accounts: number | null;
  amountCents: number;
  group: StatusGroup;
  status: string;
  /** Accounts paid for and not delivered yet. Null when not tracked per account (older hand entries). */
  outstanding: number | null;
  href: string;
  /** Unpaid payment links only: the private page path, for Copy link. */
  payToken?: string;
  /** Site orders: when the order is due by the promise it was placed with. Null when it has none. */
  dueAt?: Date | null;
  /** Site orders: the promise was given in hours. */
  inHours?: boolean;
  /** Payment links: the moment the link stops being payable. */
  expiresAt?: Date;
  /** The partner id stored on the record itself (payment links, and site orders that carry one). Never guessed. */
  partnerId: string | null;
  /** Site orders: how the order was attributed at checkout. */
  source?: "retail" | "partner" | "referral";
  /** Site orders: the buyer. */
  userId?: string;
};

export const TYPE_LABEL: Record<OrderType, string> = {
  site: "Site order",
  link: "Payment link",
  bulk: "Bulk, by hand",
  manual: "Manual sale",
};

export const GROUP_LABEL: Record<StatusGroup, string> = {
  paid: "Paid",
  unpaid: "Unpaid",
  review: "Needs review",
  closed: "Closed",
};

const LINK_STATUS: Record<WholesaleStatus, { group: StatusGroup; label: string }> = {
  unpaid: { group: "unpaid", label: "Unpaid" },
  paid: { group: "paid", label: "Paid" },
  expired: { group: "closed", label: "Expired, not paid" },
  cancelled: { group: "closed", label: "Cancelled" },
  payment_review: { group: "review", label: "Payment needs a look" },
};

/** The link order's group and label, from the same status the order page shows. */
export function linkStatus(status: WholesaleStatus, reviewOpen: boolean): { group: StatusGroup; label: string } {
  if (status === "paid" && reviewOpen) return { group: "review", label: "Paid, needs a look" };
  return LINK_STATUS[status];
}

/** Site orders: app payments still to confirm need a look; card checkouts that never paid live on Failed checkouts. */
export function siteStatus(o: { paymentStatus: string; paymentMethod: string; blitzOrderId?: string | null }): { group: StatusGroup; label: string } | null {
  if (o.paymentStatus === "paid") return { group: "paid", label: "Paid" };
  if (o.paymentStatus === "refunded") return { group: "closed", label: "Refunded" };
  // No card page ever opened, so there is no payment to confirm.
  if (o.paymentStatus === "pending" && o.paymentMethod === "blitz" && o.blitzOrderId === null) return null;
  if (o.paymentStatus === "pending" && o.paymentMethod !== "stripe") return { group: "review", label: "Payment to confirm" };
  return null;
}

async function demoIds(db: Database): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.email, DEMO_EMAILS));
  return rows.map((r) => r.id);
}

type SlotCount = { originals: number; delivered: number };

async function slotCounts(db: Database, kind: "bulk" | "manual", ids: string[]): Promise<Map<string, SlotCount>> {
  const out = new Map<string, SlotCount>();
  if (!ids.length) return out;
  const col = kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId;
  const rows = await db
    .select({ parent: col, deliveredAt: accountSlots.deliveredAt })
    .from(accountSlots)
    .where(and(inArray(col, ids), isNull(accountSlots.replacesSlotId)));
  for (const r of rows) {
    const c = out.get(r.parent!) ?? { originals: 0, delivered: 0 };
    c.originals += 1;
    if (r.deliveredAt) c.delivered += 1;
    out.set(r.parent!, c);
  }
  return out;
}

/**
 * Every order as one row each. Demo buyers are left out, as on the site
 * order list. No limit: callers filter.
 */
export async function allOrderRows(db: Database, now: Date = new Date()): Promise<OrderRow[]> {
  const demo = await demoIds(db);
  const [site, bulk, manual] = await Promise.all([
    db
      .select({ o: orders, email: users.email, name: users.name })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .where(and(inArray(orders.paymentStatus, ["paid", "refunded", "pending"]), demo.length ? notInArray(orders.userId, demo) : undefined))
      .orderBy(desc(orders.createdAt)),
    db
      .select({ b: bulkSales, link: bulkPaymentLinks, partner: partners.businessName })
      .from(bulkSales)
      .leftJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
      .leftJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
      .orderBy(desc(bulkSales.soldAt)),
    db.select().from(manualOrders).orderBy(desc(manualOrders.soldAt)),
  ]);

  // Site accounts handed over, per order (replaced accounts count as handed over: a replacement exists).
  const siteIds = site.map((s) => s.o.id);
  const handed = new Map<string, number>();
  if (siteIds.length) {
    const ds = await db
      .select({ orderId: deliverables.orderId, status: deliverables.status, deliveredAt: deliverables.deliveredAt })
      .from(deliverables)
      .where(and(inArray(deliverables.orderId, siteIds), isNull(deliverables.replacesDeliverableId), or(eq(deliverables.status, "delivered"), eq(deliverables.status, "replaced"))));
    for (const d of ds) handed.set(d.orderId, (handed.get(d.orderId) ?? 0) + 1);
  }
  const [bulkSlots, manualSlots] = await Promise.all([
    slotCounts(db, "bulk", bulk.map((x) => x.b.id)),
    slotCounts(db, "manual", manual.map((x) => x.id)),
  ]);

  const rows: OrderRow[] = [];
  for (const { o, email, name } of site) {
    const st = siteStatus(o);
    if (!st) continue;
    const outstanding = o.paymentStatus === "paid" && o.fulfillmentStatus !== "delivered" ? Math.max(0, o.quantity - (handed.get(o.id) ?? 0)) : 0;
    rows.push({
      key: `site:${o.id}`,
      id: o.id,
      type: "site",
      ref: o.orderCode,
      who: name || email,
      at: o.paidAt ?? o.createdAt,
      accounts: o.quantity,
      amountCents: o.totalCents,
      group: st.group,
      status: st.label,
      outstanding,
      href: `/admin/orders/${o.orderCode}`,
      partnerId: o.partnerId,
      source: o.source,
      userId: o.userId,
      dueAt: outstanding > 0 ? dueAt(o) : null,
      inHours: o.etaHours !== null,
    });
  }
  for (const { b, link, partner } of bulk) {
    const slots = bulkSlots.get(b.id) ?? { originals: 0, delivered: 0 };
    // Accounts sold but not set up as slots yet still need handing over.
    const undelivered = Math.max(0, b.accounts - slots.delivered);
    if (link) {
      const status = effectiveStatus(b.paymentStatus, link.expiresAt, now);
      const st = linkStatus(status, Boolean(link.reviewOpenedAt && !link.reviewResolvedAt));
      rows.push({
        key: `bulk:${b.id}`,
        id: b.id,
        type: "link",
        ref: link.orderCode,
        who: partner ?? b.coachName,
        at: status === "paid" ? (link.paidAt ?? b.soldAt) : link.createdAt,
        accounts: b.accounts,
        amountCents: link.totalCents,
        group: st.group,
        status: st.label,
        outstanding: status === "paid" ? undelivered : 0,
        href: `/admin/allocations/bulk/${b.id}`,
        payToken: status === "unpaid" ? link.token : undefined,
        expiresAt: link.expiresAt,
        partnerId: link.partnerId,
      });
    } else {
      const tracked = b.createdAt >= NEW_ORDERS_FROM || slots.originals > 0;
      rows.push({
        key: `bulk:${b.id}`,
        id: b.id,
        type: "bulk",
        ref: "",
        who: b.coachName,
        at: b.soldAt,
        accounts: b.accounts,
        amountCents: b.revenueCents,
        group: "paid",
        status: "Paid",
        outstanding: tracked ? undelivered : null,
        href: `/admin/allocations/bulk/${b.id}`,
        partnerId: null,
      });
    }
  }
  for (const m of manual) {
    const slots = manualSlots.get(m.id);
    rows.push({
      key: `manual:${m.id}`,
      id: m.id,
      type: "manual",
      ref: "",
      who: m.customerName,
      at: m.soldAt,
      accounts: slots ? slots.originals : null,
      amountCents: m.amountCents,
      group: "paid",
      status: "Paid",
      // A manual sale has no account count until its accounts are set up.
      outstanding: slots ? slots.originals - slots.delivered : null,
      href: `/admin/allocations/manual/${m.id}`,
      partnerId: null,
    });
  }
  return rows.sort((a, b) => b.at.getTime() - a.at.getTime());
}

export type OrderFilters = { type?: OrderType; group?: StatusGroup | "outstanding"; q?: string };

export function filterRows(rows: OrderRow[], f: OrderFilters): OrderRow[] {
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.type && r.type !== f.type) return false;
    if (f.group === "outstanding") {
      if (!(r.outstanding && r.outstanding > 0)) return false;
    } else if (f.group && r.group !== f.group) return false;
    if (q && !`${r.who} ${r.ref}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export type OrderCounts = {
  byGroup: Record<StatusGroup, number>;
  byType: Record<OrderType, number>;
  outstandingOrders: number;
  outstandingUnits: number;
  unpaidCents: number;
};

export function countRows(rows: OrderRow[]): OrderCounts {
  const c: OrderCounts = {
    byGroup: { paid: 0, unpaid: 0, review: 0, closed: 0 },
    byType: { site: 0, link: 0, bulk: 0, manual: 0 },
    outstandingOrders: 0,
    outstandingUnits: 0,
    unpaidCents: 0,
  };
  for (const r of rows) {
    c.byGroup[r.group] += 1;
    c.byType[r.type] += 1;
    if (r.outstanding && r.outstanding > 0) {
      c.outstandingOrders += 1;
      c.outstandingUnits += r.outstanding;
    }
    if (r.group === "unpaid") c.unpaidCents += r.amountCents;
  }
  return c;
}

export function parseOrderFilters(params: Record<string, string | string[] | undefined>): OrderFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const type = one(params.type);
  const status = one(params.status);
  const q = one(params.q)?.slice(0, 80);
  return {
    type: type && type in TYPE_LABEL ? (type as OrderType) : undefined,
    group: status === "outstanding" || (status && status in GROUP_LABEL) ? (status as StatusGroup | "outstanding") : undefined,
    q: q || undefined,
  };
}

/**
 * Paid site orders measured against the promise each was placed with. Orders
 * from before a promise was saved have no due time and never count as late.
 */
export function lateness(rows: OrderRow[], targetMaxHours: number, now: Date) {
  const waiting = rows.filter((r) => r.dueAt && r.outstanding && r.outstanding > 0);
  const late = waiting.filter((r) => r.dueAt! <= now);
  const pastTarget = waiting.filter((r) => r.dueAt! > now && r.inHours && now.getTime() - r.at.getTime() > targetMaxHours * 3_600_000);
  return { late, pastTarget };
}
