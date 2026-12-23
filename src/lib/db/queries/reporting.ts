import { and, desc, eq, gte, isNull, lt, notInArray, or, sql, count } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accountSlots,
  bulkSales,
  commissions,
  deliverables,
  manualOrders,
  orders,
  partners,
  products,
  replacements,
  users,
} from "@/lib/db/schema";
import { notChargedAsReplacement } from "@/lib/inventory/slots";
import { countedBulkSale } from "@/lib/wholesale/counted";
import { demoUserIds, testBuyerUserIds, type Reader } from "@/lib/db/queries/demo-exclusion";
import type { LegacyTotals } from "@/lib/finance/profit";

const paid = eq(orders.paymentStatus, "paid");

// Seeded demo orders (see scripts/seed.ts) and the owner's own test
// purchases never count toward real revenue/order numbers shown in the
// admin panel; callers merge this in via `and(...)` alongside `paid`. Test
// purchases still show up in the Orders list itself (see admin/orders/page),
// they're only excluded from these aggregate stats.
async function excludeDemo(on: Reader = db) {
  const [demoIds, testIds] = await Promise.all([demoUserIds(on), testBuyerUserIds(on)]);
  const ids = [...demoIds, ...testIds];
  return ids.length ? notInArray(orders.userId, ids) : undefined;
}

export type DateRange = {
  from?: Date;
  to?: Date;
  /**
   * Only orders logged before this moment (the legacy part of the Overview).
   * Newer orders are added up by the shared calculation in
   * src/lib/finance/reports.ts instead, so nothing counts twice.
   */
  createdBefore?: Date;
};

/**
 * A replacement-ledger charge tied to an account on an order logged at or
 * after `cutoff`. Those charges belong to that order's shared calculation,
 * so the legacy part leaves them out. Older entries (no account) and
 * replacements on older orders stay in the legacy part, as before.
 */
function chargedToOrderFrom(cutoff: Date) {
  return sql`exists (
    select 1 from ${accountSlots} s
    left join ${deliverables} d on d.id = s.deliverable_id
    left join ${orders} o on o.id = d.order_id
    left join ${manualOrders} m on m.id = s.manual_order_id
    left join ${bulkSales} b on b.id = s.bulk_sale_id
    where s.id = ${replacements.slotId}
      and coalesce(o.created_at, m.created_at, b.created_at) >= ${cutoff.toISOString()}::timestamptz
  )`;
}



/**
 * Paid-order totals, optionally limited to a window on `paidAt`. Pass a
 * number of days for a rolling "last N days" window, or an explicit
 * `{ from, to }` range (either bound optional, `to` is exclusive) for the
 * overview's Today / Last 7 / Last 30 / Custom pickers.
 */
export async function revenueSummary(range?: number | DateRange, on: Reader = db) {
  const window: DateRange =
    typeof range === "number"
      ? { from: new Date(Date.now() - range * 86_400_000) }
      : (range ?? {});
  const since = window.from ? gte(orders.paidAt, window.from) : undefined;
  const until = window.to ? lt(orders.paidAt, window.to) : undefined;
  const older = window.createdBefore ? lt(orders.createdAt, window.createdBefore) : undefined;
  const notDemo = await excludeDemo(on);
  const filters = [paid, since, until, older, notDemo].filter(Boolean);
  const [row] = await on
    .select({
      revenueCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      orderCount: count(),
      accountsSold: sql<number>`coalesce(sum(${orders.quantity}), 0)`,
    })
    .from(orders)
    .where(and(...filters));

  // Cost per delivered account: the per-order override if set, else the
  // product's cost-per-account basis. A replacement account whose actual cost
  // is already charged in the replacements ledger (release 2) is left out
  // here, so its cost counts exactly once.
  const [costRow] = await on
    .select({
      costCents: sql<number>`coalesce(sum(coalesce(${deliverables.costCents}, ${products.costCents})), 0)`,
    })
    .from(deliverables)
    .innerJoin(orders, eq(deliverables.orderId, orders.id))
    .innerJoin(products, eq(orders.productId, products.id))
    .where(and(...filters, notChargedAsReplacement));

  return {
    revenueCents: Number(row.revenueCents),
    costCents: Number(costRow.costCents),
    marginCents: Number(row.revenueCents) - Number(costRow.costCents),
    orderCount: Number(row.orderCount),
    accountsSold: Number(row.accountsSold),
  };
}

/**
 * Hand-entered bulk orders to coaches (see `bulkSales` in the schema),
 * optionally limited to a window on `soldAt` with the same `{ from, to }`
 * semantics as `revenueSummary`. These never pass through checkout, so the
 * owner's typed-in revenue and profit are taken as-is. A bulk order made
 * from a payment link only counts once it is paid.
 */
export async function bulkSalesSummary(range?: DateRange, on: Reader = db) {
  const since = range?.from ? gte(bulkSales.soldAt, range.from) : undefined;
  const until = range?.to ? lt(bulkSales.soldAt, range.to) : undefined;
  const older = range?.createdBefore ? lt(bulkSales.createdAt, range.createdBefore) : undefined;
  const filters = [since, until, older, countedBulkSale].filter(Boolean);
  const [row] = await on
    .select({
      revenueCents: sql<number>`coalesce(sum(${bulkSales.revenueCents}), 0)`,
      profitCents: sql<number>`coalesce(sum(${bulkSales.profitCents}), 0)`,
      saleCount: count(),
      accountsSold: sql<number>`coalesce(sum(${bulkSales.accounts}), 0)`,
    })
    .from(bulkSales)
    .where(filters.length ? and(...filters) : undefined);
  return {
    revenueCents: Number(row.revenueCents),
    profitCents: Number(row.profitCents),
    saleCount: Number(row.saleCount),
    accountsSold: Number(row.accountsSold),
  };
}

/** Most recent bulk sales, newest first, for the Overview's entry log. */
export async function recentBulkSales(limit = 20) {
  return db
    .select()
    .from(bulkSales)
    .orderBy(desc(bulkSales.soldAt), desc(bulkSales.createdAt))
    .limit(limit);
}

/**
 * One-off orders the owner logged by hand (see `manualOrders` in the schema),
 * optionally limited to a window on `soldAt` with the same `{ from, to }`
 * semantics as `revenueSummary`. These never pass through checkout, so the
 * typed-in amount is taken as-is; profit is 0 unless the owner filled it in.
 */
export async function manualOrdersSummary(range?: DateRange, on: Reader = db) {
  const since = range?.from ? gte(manualOrders.soldAt, range.from) : undefined;
  const until = range?.to ? lt(manualOrders.soldAt, range.to) : undefined;
  const older = range?.createdBefore ? lt(manualOrders.createdAt, range.createdBefore) : undefined;
  const filters = [since, until, older].filter(Boolean);
  const [row] = await on
    .select({
      amountCents: sql<number>`coalesce(sum(${manualOrders.amountCents}), 0)`,
      profitCents: sql<number>`coalesce(sum(${manualOrders.profitCents}), 0)`,
      orderCount: count(),
    })
    .from(manualOrders)
    .where(filters.length ? and(...filters) : undefined);
  return {
    amountCents: Number(row.amountCents),
    profitCents: Number(row.profitCents),
    orderCount: Number(row.orderCount),
  };
}

/** Most recent hand-entered orders, newest first, for the Overview's log. */
export async function recentManualOrders(limit = 20) {
  return db
    .select()
    .from(manualOrders)
    .orderBy(desc(manualOrders.soldAt), desc(manualOrders.createdAt))
    .limit(limit);
}

/**
 * Replacement-account costs (banned accounts the owner had to replace),
 * optionally limited to a window on `replacedAt`. The Overview subtracts
 * `costCents` from profit so the profit figure reflects real cost.
 */
export async function replacementsSummary(range?: DateRange, on: Reader = db) {
  const since = range?.from ? gte(replacements.replacedAt, range.from) : undefined;
  const until = range?.to ? lt(replacements.replacedAt, range.to) : undefined;
  const older = range?.createdBefore ? sql`not ${chargedToOrderFrom(range.createdBefore)}` : undefined;
  const filters = [since, until, older].filter(Boolean);
  const [row] = await on
    .select({
      costCents: sql<number>`coalesce(sum(${replacements.costCents}), 0)`,
      entryCount: count(),
      accounts: sql<number>`coalesce(sum(${replacements.accounts}), 0)`,
    })
    .from(replacements)
    .where(filters.length ? and(...filters) : undefined);
  return {
    costCents: Number(row.costCents),
    entryCount: Number(row.entryCount),
    accounts: Number(row.accounts),
  };
}

export async function recentReplacements(limit = 20) {
  return db
    .select()
    .from(replacements)
    .orderBy(desc(replacements.replacedAt), desc(replacements.createdAt))
    .limit(limit);
}

/**
 * The legacy part of the Overview for a window: orders logged before
 * `createdBefore`, added up exactly as the Overview always did (site margin
 * plus typed manual and bulk profit, minus replacement costs not tied to a
 * newer order). Nothing here is recalculated or rewritten.
 */
export async function legacyTotals(range: DateRange & { createdBefore: Date }, on: Reader = db): Promise<LegacyTotals> {
  const [site, bulk, manual, repl] = await Promise.all([
    revenueSummary(range, on),
    bulkSalesSummary(range, on),
    manualOrdersSummary(range, on),
    replacementsSummary(range, on),
  ]);
  return {
    siteRevenueCents: site.revenueCents,
    siteMarginCents: site.marginCents,
    siteOrders: site.orderCount,
    siteAccounts: site.accountsSold,
    bulkRevenueCents: bulk.revenueCents,
    bulkTypedProfitCents: bulk.profitCents,
    bulkOrders: bulk.saleCount,
    bulkAccounts: bulk.accountsSold,
    manualRevenueCents: manual.amountCents,
    manualTypedProfitCents: manual.profitCents,
    manualOrders: manual.orderCount,
    replacementCents: repl.costCents,
  };
}

/** Revenue split per payment rail, the processor-risk gauge. */
export async function railMix() {
  const notDemo = await excludeDemo();
  return db
    .select({
      method: orders.paymentMethod,
      revenueCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      orderCount: count(),
    })
    .from(orders)
    .where(notDemo ? and(paid, notDemo) : paid)
    .groupBy(orders.paymentMethod);
}

export async function sourceMix() {
  const notDemo = await excludeDemo();
  return db
    .select({
      source: orders.source,
      revenueCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      accountsSold: sql<number>`coalesce(sum(${orders.quantity}), 0)`,
    })
    .from(orders)
    .where(notDemo ? and(paid, notDemo) : paid)
    .groupBy(orders.source);
}

export async function topCustomers(limit = 10) {
  const notDemo = await excludeDemo();
  return db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      ltvCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      orderCount: count(orders.id),
      accountsBought: sql<number>`coalesce(sum(${orders.quantity}), 0)`,
    })
    .from(users)
    .innerJoin(
      orders,
      and(eq(orders.userId, users.id), paid, notDemo),
    )
    .groupBy(users.id, users.email, users.name, users.role)
    .orderBy(desc(sql`sum(${orders.totalCents})`))
    .limit(limit);
}

export async function commissionSummary() {
  const rows = await db
    .select({
      status: commissions.status,
      totalCents: sql<number>`coalesce(sum(${commissions.amountCents}), 0)`,
    })
    .from(commissions)
    .groupBy(commissions.status);
  return {
    accruedCents: Number(rows.find((r) => r.status === "accrued")?.totalCents ?? 0),
    paidCents: Number(rows.find((r) => r.status === "paid")?.totalCents ?? 0),
  };
}

export async function partnerVolumes() {
  const [demoIds, testIds] = await Promise.all([demoUserIds(), testBuyerUserIds()]);
  const excludedIds = [...demoIds, ...testIds];
  const notDemoPartner = excludedIds.length
    ? // A name-only partner has no user; NULL NOT IN (...) would hide it.
      or(isNull(partners.userId), notInArray(partners.userId, excludedIds))
    : undefined;
  const notDemoOrder = excludedIds.length
    ? notInArray(orders.userId, excludedIds)
    : undefined;
  return db
    .select({
      partnerId: partners.id,
      businessName: partners.businessName,
      status: partners.status,
      revenueCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      accountsSold: sql<number>`coalesce(sum(${orders.quantity}), 0)`,
      orderCount: count(orders.id),
    })
    .from(partners)
    .leftJoin(
      orders,
      and(eq(orders.partnerId, partners.id), paid, notDemoOrder),
    )
    .where(notDemoPartner)
    .groupBy(partners.id, partners.businessName, partners.status)
    .orderBy(desc(sql`coalesce(sum(${orders.totalCents}), 0)`));
}

export async function customerLtv(userId: string) {
  const notDemo = await excludeDemo();
  const filters = [eq(orders.userId, userId), paid, notDemo].filter(Boolean);
  const [row] = await db
    .select({
      ltvCents: sql<number>`coalesce(sum(${orders.totalCents}), 0)`,
      orderCount: count(),
      accountsBought: sql<number>`coalesce(sum(${orders.quantity}), 0)`,
    })
    .from(orders)
    .where(and(...filters));
  return {
    ltvCents: Number(row.ltvCents),
    orderCount: Number(row.orderCount),
    accountsBought: Number(row.accountsBought),
  };
}
