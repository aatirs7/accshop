import type { Database } from "@/lib/db";
import { addDays, parseMetricsRange, shopDays } from "@/lib/admin/metrics-range";
import { basisNote, dashboardData, overviewMoney } from "@/lib/admin/dashboard";
import type { OverviewProfit } from "@/lib/finance/profit";
import { supplierFinance } from "@/lib/finance/reports";
import { shopToday } from "@/lib/orders/status";

/**
 * Business summary for the owner's ASID workspace. Read only, totals only.
 *
 * It works nothing out itself: money is the Overview's own calculation over
 * the Overview's own New York days, and the position is the Overview's.
 * Only what is listed here ever leaves: never a customer, partner, affiliate
 * or order, never a note, address, code, link, stock login or payout detail.
 */

/** Every field adds up: the days of a month sum to the month, exactly. */
function money(p: OverviewProfit) {
  const f = p.fresh;
  return {
    /** After refunds, as the Overview shows it. */
    revenueCents: p.revenueCents,
    /** Sales from before costs were tracked per account, with profit as typed in. */
    olderRevenueCents: p.revenueCents - f.revenueCents + f.refundCents,
    olderProfitCents: p.legacyProfitCents,
    /** Sales since then, before refunds, and everything taken off them, once each. */
    salesCents: f.revenueCents,
    refundCents: f.refundCents,
    stockCostCents: f.cogsCents,
    /** The part of the stock cost that is an estimate. */
    estimatedCostCents: f.estimatedCostCents,
    replacementCents: f.replacementCostCents + f.estimatedReplacementCents,
    commissionCents: f.commissionCents,
    /** Revenue whose account cost is not known. Never counted as profit. */
    unknownCostRevenueCents: f.unresolvedCents,
    contributionCents: p.contributionCents,
    siteOrders: p.orders.site,
    manualOrders: p.orders.manual,
    bulkOrders: p.orders.bulk,
    accounts: p.orders.accounts,
  };
}

/** Facts about a whole period that cannot be added up day by day. */
function period(p: OverviewProfit) {
  const b = basisNote(p);
  return { ...money(p), unknownCostOrders: p.fresh.unknownOrders, exact: b.exact, basis: b.long };
}

export type AsidFeed = Awaited<ReturnType<typeof asidFeed>>;

export async function asidFeed(db: Database, now: Date = new Date()) {
  const today = shopToday(now);
  const first = `${today.slice(0, 7)}-01`;
  const month = parseMetricsRange({ range: "month" }, now);
  const beforeLast = addDays(first, -1);
  const beforeFirst = `${beforeLast.slice(0, 7)}-01`;
  const days: string[] = [];
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d);

  const [[total, before, ...each], dash, suppliers] = await Promise.all([
    overviewMoney(db, [{ from: month.from, to: month.to }, shopDays(beforeFirst, beforeLast), ...days.map((d) => shopDays(d, d))]),
    dashboardData(db, now),
    supplierFinance(db, now),
  ]);
  const p = dash.position;
  return {
    v: 1 as const,
    generatedAt: now.toISOString(),
    timezone: "America/New_York",
    today,
    month: { month: first.slice(0, 7), total: period(total), days: days.map((day, i) => ({ day, ...money(each[i]) })) },
    previous: { month: beforeFirst.slice(0, 7), total: period(before) },
    position: {
      readyStock: p.readyStock,
      accountsToDeliver: p.stillToDeliver,
      ordersToDeliver: p.stillToDeliverOrders,
      unpaidLinks: p.unpaidLinks,
      unpaidLinksCents: p.unpaidLinksCents,
      supplierPayableCents: p.supplierPayableCents,
      supplierUnitsOwed: p.supplierUnitsOwed,
      stockToCheck: p.pendingCheck,
    },
    /** What the Overview says needs the owner: a title and a count, no details. */
    attention: dash.queue.map((q) => ({ key: q.key.startsWith("low-") ? "low-stock" : q.key, title: q.title, count: q.count })),
    suppliers: suppliers.map((s) => ({
      name: s.name,
      readyUnits: s.readyUnits,
      unitsOwed: s.unitsOwed,
      avgLeadDays: s.avgLeadDays,
      deliveries: s.receiptCount,
      reviewed: s.reviewed,
      approvedPct: s.approvedRate.pct,
      accountsUsed: s.accountsUsed,
      accountsReplaced: s.accountsReplaced,
    })),
  };
}
