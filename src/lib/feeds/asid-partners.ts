import { and, eq, gte, lt, ne, notInArray } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { affiliateCommissions, affiliates, commissions, orders, partners, purchaseOrders, saleSources, users } from "@/lib/db/schema";
import { parseMetricsRange } from "@/lib/admin/metrics-range";
import { excludedUserIds } from "@/lib/finance/reports";
import { shopToday } from "@/lib/orders/status";
import { snapshots } from "@/lib/purchasing/store";

/**
 * Two small blocks for the owner's ASID workspace, sent only when asked for.
 * Read only.
 *
 * `partners`: paid sales of this New York month by the partner who sent them.
 * The partner's name and two counts, nothing else: no code, email, buyer,
 * order, amount or payout.
 *
 * - The commission record decides who sent a sale, the same record that pays
 *   them, so a sale is under one partner at most. An affiliate's comes before
 *   a partner organisation's.
 * - Refunded orders and reversed commissions are left out, and so is
 *   everything a partner bought for itself: that is wholesale.
 * - `otherSales` came by referral and no partner is known.
 *
 * `stock`: accounts paid to suppliers for and not received.
 */
export const PARTNERS_HEADER = "x-asid-partners";
export const PARTNERS_V1 = "1";

export async function asidPartners(db: Database, now: Date = new Date()) {
  const month = parseMetricsRange({ range: "month" }, now);
  const excluded = await excludedUserIds(db);
  const rows = await db
    .select({
      buyer: orders.userId,
      bought: orders.source,
      accounts: orders.quantity,
      affiliate: affiliates.userId,
      affiliateName: users.name,
      username: affiliates.username,
      partner: partners.id,
      partnerUser: partners.userId,
      partnerName: partners.businessName,
      channel: saleSources.lastChannel,
    })
    .from(orders)
    .leftJoin(affiliateCommissions, and(eq(affiliateCommissions.orderId, orders.id), ne(affiliateCommissions.status, "reversed")))
    .leftJoin(affiliates, eq(affiliates.id, affiliateCommissions.affiliateId))
    .leftJoin(users, eq(users.id, affiliates.userId))
    .leftJoin(commissions, and(eq(commissions.orderId, orders.id), ne(commissions.status, "reversed")))
    .leftJoin(partners, eq(partners.id, commissions.partnerId))
    .leftJoin(saleSources, eq(saleSources.orderId, orders.id))
    .where(and(eq(orders.paymentStatus, "paid"), month.from ? gte(orders.paidAt, month.from) : undefined, month.to ? lt(orders.paidAt, month.to) : undefined, excluded.length ? notInArray(orders.userId, excluded) : undefined));

  const by = new Map<string, { name: string; sales: number; accounts: number }>();
  let otherSales = 0;
  for (const r of rows) {
    const own = r.bought === "partner" || (r.partnerUser !== null && r.partnerUser === r.buyer);
    // One person is one partner, also with both an affiliate account and an organisation.
    const who = r.affiliate
      ? { key: r.affiliate, name: publicName(r.affiliateName) ?? publicName(r.username) }
      : r.partner && !own
        ? { key: r.partnerUser ?? r.partner, name: publicName(r.partnerName) }
        : null;
    if (!who) {
      if (r.channel === "referral" && !own) otherSales += 1;
      continue;
    }
    const p = by.get(who.key) ?? { name: who.name ?? "Partner with no name", sales: 0, accounts: 0 };
    by.set(who.key, { ...p, sales: p.sales + 1, accounts: p.accounts + r.accounts });
  }
  return { v: 1 as const, month: shopToday(now).slice(0, 7), rows: distinct([...by.values()].sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name))), otherSales };
}

/** An email typed as a name never leaves. */
const publicName = (name: string | null) => {
  const n = name?.trim();
  return n && !n.includes("@") ? n.slice(0, 100) : null;
};

/** Partners with the same name stay apart and are all numbered, so no reader takes one of them for the other. */
function distinct<T extends { name: string }>(rows: T[]): T[] {
  const same = (name: string) => rows.filter((r) => r.name.toLowerCase() === name.toLowerCase());
  return rows.map((r) => (same(r.name).length > 1 ? { ...r, name: `${r.name} (${same(r.name).indexOf(r) + 1})` } : r));
}

/** Whole accounts covered by money paid on an open purchase order, beyond what arrived. Never more than the order still expects. */
export async function asidStock(db: Database) {
  const open = await snapshots(db, await db.select().from(purchaseOrders).where(eq(purchaseOrders.isTest, false)));
  const prepaidUnits = open
    .filter((s) => s.status !== "draft" && s.status !== "cancelled" && s.po.unitPriceCents > 0)
    .reduce((n, s) => n + Math.max(0, Math.min(s.figures.unitsOwed, Math.floor(s.figures.advanceOutstandingCents / s.po.unitPriceCents) - s.counts.pending)), 0);
  return { v: 1 as const, prepaidUnits };
}
