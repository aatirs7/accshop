import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, ne, notInArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountSlots,
  affiliateCommissions,
  bulkSales,
  commissions,
  deliverables,
  manualOrders,
  orders,
  products,
  purchaseOrders,
  purchaseReceipts,
  replacements,
  stockAccounts,
  stockThresholds,
  suppliers,
  users,
} from "@/lib/db/schema";
import { DEMO_EMAILS, TEST_BUYER_EMAILS } from "@/lib/db/queries/demo-exclusion";
import { PER_ACCOUNT_WARRANTY_FROM } from "@/lib/inventory/slots";
import { availableStock } from "@/lib/inventory/store";
import { countedBulkSale } from "@/lib/wholesale/counted";
import { supplierBalances } from "@/lib/purchasing/store";
import {
  datedOrderProfit,
  daysBetween,
  rate,
  sumProfit,
  type DatedOrder,
  type DateWindow,
  type OrderProfit,
} from "@/lib/finance/profit";

/**
 * Finance read models. Read only: nothing here writes, and nothing changes
 * how past figures were stored. Every function takes the database so it can
 * be tested on PGlite.
 */

/** Orders from this moment carry per-account stock, so their profit can be worked out from actual cost. */
export const NEW_ORDERS_FROM = PER_ACCOUNT_WARRANTY_FROM;

export async function excludedUserIds(db: Database): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.email, [...DEMO_EMAILS, ...TEST_BUYER_EMAILS]));
  return rows.map((r) => r.id);
}

/** The product's configured cost, or null when there is none, so a missing cost is never taken as $0. */
async function defaultCostCents(db: Database): Promise<number | null> {
  const [p] = await db.select({ c: products.costCents }).from(products).orderBy(asc(products.sort)).limit(1);
  return p?.c || null;
}

/** A manual order's typed profit: null when left blank. On entries from before that was recorded, 0 means blank. */
export function manualTypedProfit(m: { profitCents: number; profitEntered: boolean | null }): number | null {
  if (m.profitEntered === false) return null;
  return m.profitEntered || m.profitCents !== 0 ? m.profitCents : null;
}

/** A manual order as the shared calculation needs it. */
export function manualParent(m: typeof manualOrders.$inferSelect): SlotParent {
  return { id: m.id, revenueCents: m.amountCents, accounts: m.accounts, supplierId: m.supplierId, label: m.customerName, saleAt: m.soldAt, typedProfitCents: manualTypedProfit(m) };
}

export type OrderFinanceRow = {
  kind: "retail" | "manual" | "bulk";
  id: string;
  label: string;
  href: string;
  at: Date;
  /** Set for orders placed from release 2 on. */
  profit: OrderProfit | null;
  /** Manual and bulk: the profit typed in. Legacy figure on older orders; on newer manual orders it stands in for unknown costs. */
  typedProfitCents: number | null;
  /** Older site orders: revenue minus recorded or default cost, as before. */
  legacyMarginCents: number | null;
  status: string;
};

type Charge = { at: Date; cents: number };

/** Replacement-ledger charges per replacement slot, with the day each was charged. */
async function chargesFor(db: Database, slotIds: string[]) {
  const m = new Map<string, Charge>();
  if (!slotIds.length) return m;
  const rows = await db
    .select({ slotId: replacements.slotId, c: replacements.costCents, at: replacements.replacedAt })
    .from(replacements)
    .where(inArray(replacements.slotId, slotIds));
  for (const r of rows) {
    if (!r.slotId) continue;
    const prev = m.get(r.slotId);
    m.set(r.slotId, { at: prev?.at ?? r.at, cents: (prev?.cents ?? 0) + r.c });
  }
  return m;
}

/**
 * Site orders as dated orders for the shared calculation. Only paid or
 * refunded orders from real buyers; test and demo buyers are left out.
 */
async function retailDated(db: Database, where: { ids?: string[]; from?: Date }) {
  const out = new Map<string, { dated: DatedOrder; legacy: boolean }>();
  if (where.ids && !where.ids.length) return out;
  const excluded = await excludedUserIds(db);
  const ords = await db
    .select({ o: orders, productCost: products.costCents })
    .from(orders)
    .innerJoin(products, eq(products.id, orders.productId))
    .where(
      and(
        where.ids ? inArray(orders.id, where.ids) : undefined,
        where.from ? gte(orders.createdAt, where.from) : undefined,
        inArray(orders.paymentStatus, ["paid", "refunded"]),
        excluded.length ? notInArray(orders.userId, excluded) : undefined,
      ),
    );
  const ids = ords.map((x) => x.o.id);
  if (!ids.length) return out;
  const [ds, slotRows, comm, aff] = await Promise.all([
    db.select().from(deliverables).where(inArray(deliverables.orderId, ids)),
    db
      .select({ id: accountSlots.id, deliverableId: accountSlots.deliverableId })
      .from(accountSlots)
      .innerJoin(deliverables, eq(deliverables.id, accountSlots.deliverableId))
      .where(inArray(deliverables.orderId, ids)),
    db
      .select({ orderId: commissions.orderId, c: sql<number>`coalesce(sum(${commissions.amountCents}), 0)` })
      .from(commissions)
      .where(and(inArray(commissions.orderId, ids), ne(commissions.status, "reversed")))
      .groupBy(commissions.orderId),
    db
      .select({ orderId: affiliateCommissions.orderId, c: sql<number>`coalesce(sum(${affiliateCommissions.amountCents}), 0)` })
      .from(affiliateCommissions)
      .where(and(inArray(affiliateCommissions.orderId, ids), ne(affiliateCommissions.status, "reversed")))
      .groupBy(affiliateCommissions.orderId),
  ]);
  const charges = await chargesFor(db, slotRows.map((s) => s.id));
  const slotByDeliverable = new Map(slotRows.map((s) => [s.deliverableId!, s]));
  const commBy = new Map<string, number>();
  for (const r of [...comm, ...aff]) if (r.orderId) commBy.set(r.orderId, (commBy.get(r.orderId) ?? 0) + Number(r.c));

  for (const { o, productCost } of ords) {
    const mine = ds.filter((d) => d.orderId === o.id);
    const originals = mine.filter((d) => !d.replacesDeliverableId);
    const reps: DatedOrder["replacements"] = [];
    for (const r of mine.filter((d) => d.replacesDeliverableId)) {
      const slot = slotByDeliverable.get(r.id);
      const charge = slot ? charges.get(slot.id) : undefined;
      if (charge) reps.push(charge);
      else if (r.costCents != null) reps.push({ at: r.createdAt, cents: r.costCents }); // older claim replacement with a recorded cost
      else reps.push({ at: r.createdAt, cents: null });
    }
    out.set(o.id, {
      legacy: o.createdAt < NEW_ORDERS_FROM,
      dated: {
        kind: "retail",
        id: o.id,
        label: o.orderCode,
        href: `/admin/orders/${o.orderCode}`,
        saleAt: o.paidAt ?? o.createdAt,
        accountsSold: o.quantity,
        typedProfitCents: null,
        status: o.paymentStatus === "refunded" ? "Refunded" : "Paid",
        revenueCents: o.totalCents,
        accountCosts: originals.map((d) => d.costCents ?? null),
        estimateCents: productCost || null,
        refundCents: o.paymentStatus === "refunded" ? o.totalCents : 0,
        commissionCents: commBy.get(o.id) ?? 0,
        replacements: reps,
      },
    });
  }
  return out;
}

/** Profit for site orders (any age); left out if it isn't a paid or refunded real order. */
export async function retailOrderFinance(db: Database, orderIds: string[]) {
  const out = new Map<string, { profit: OrderProfit; legacy: boolean }>();
  for (const [id, r] of await retailDated(db, { ids: orderIds })) out.set(id, { profit: datedOrderProfit(r.dated), legacy: r.legacy });
  return out;
}

type SlotParent = {
  id: string;
  revenueCents: number;
  accounts: number | null;
  /** Manual: supplier picked for the estimate. */
  supplierId?: string | null;
  label?: string;
  saleAt?: Date;
  typedProfitCents?: number | null;
};

/** Manual or bulk orders as dated orders, from their account slots. */
async function slotDated(db: Database, kind: "manual" | "bulk", parents: SlotParent[]) {
  const out = new Map<string, DatedOrder>();
  if (!parents.length) return out;
  const col = kind === "manual" ? accountSlots.manualOrderId : accountSlots.bulkSaleId;
  const slots = await db
    .select({
      id: accountSlots.id,
      parentId: col,
      replacesSlotId: accountSlots.replacesSlotId,
      stockAccountId: accountSlots.stockAccountId,
      unitCostCents: accountSlots.unitCostCents,
      createdAt: accountSlots.createdAt,
    })
    .from(accountSlots)
    .where(inArray(col, parents.map((p) => p.id)));
  const charges = await chargesFor(db, slots.map((s) => s.id));
  const productCost = await defaultCostCents(db);
  const supIds = [...new Set(parents.map((p) => p.supplierId).filter((x): x is string => !!x))];
  const supCost = new Map(
    supIds.length ? (await db.select({ id: suppliers.id, c: suppliers.defaultCostCents }).from(suppliers).where(inArray(suppliers.id, supIds))).map((r) => [r.id, r.c]) : [],
  );
  for (const p of parents) {
    const mine = slots.filter((s) => s.parentId === p.id);
    const originals = mine.filter((s) => !s.replacesSlotId);
    const costs: (number | null)[] = originals.map((s) => (s.stockAccountId ? s.unitCostCents : null));
    // Accounts sold but not set up as slots yet are unassigned too.
    const sold = Math.max(p.accounts ?? 0, originals.length);
    for (let i = costs.length; i < sold; i++) costs.push(null);
    const reps: DatedOrder["replacements"] = [];
    for (const s of mine) {
      if (!s.replacesSlotId) continue;
      const charge = charges.get(s.id);
      if (charge) reps.push(charge);
      else if (!s.stockAccountId) reps.push({ at: s.createdAt, cents: null });
    }
    out.set(p.id, {
      kind,
      id: p.id,
      label: p.label ?? "",
      href: `/admin/allocations/${kind}/${p.id}`,
      saleAt: p.saleAt ?? new Date(0),
      // A manual sale counts too: what was typed, or the accounts set up on it. With neither it stays 0 and is marked unknown.
      accountsSold: kind === "bulk" ? (p.accounts ?? 0) : sold,
      typedProfitCents: p.typedProfitCents ?? null,
      typedIsProvisional: kind === "manual",
      status: kind === "bulk" ? "Bulk" : "Manual",
      revenueCents: p.revenueCents,
      accountCosts: costs,
      // The picked supplier's cost when there is one, else the product's.
      estimateCents: p.supplierId ? (supCost.get(p.supplierId) ?? null) : productCost,
      refundCents: 0,
      commissionCents: 0,
      replacements: reps,
      // A manual order with no number of accounts: its cost can't be estimated.
      accountsUnknown: sold === 0,
    });
  }
  return out;
}

/** Profit for manual or bulk orders from their account slots. */
export async function slotOrderFinance(db: Database, kind: "manual" | "bulk", parents: SlotParent[]) {
  const out = new Map<string, OrderProfit>();
  for (const [id, d] of await slotDated(db, kind, parents)) out.set(id, datedOrderProfit(d));
  return out;
}

/**
 * Every real order from the cutoff on (site, manual and bulk), dated for the
 * shared calculation. The Overview, the order pages and Supplier finance all
 * add these up the same way. Older orders are never in here.
 */
export async function newOrders(db: Database): Promise<DatedOrder[]> {
  const [retail, manual, bulk] = await Promise.all([
    retailDated(db, { from: NEW_ORDERS_FROM }),
    db.select().from(manualOrders).where(gte(manualOrders.createdAt, NEW_ORDERS_FROM)),
    // A payment link order joins the totals only once it is paid.
    db.select().from(bulkSales).where(and(gte(bulkSales.createdAt, NEW_ORDERS_FROM), countedBulkSale)),
  ]);
  const [m, b] = await Promise.all([
    slotDated(
      db,
      "manual",
      manual.map(manualParent),
    ),
    slotDated(
      db,
      "bulk",
      bulk.map((x) => ({ id: x.id, revenueCents: x.revenueCents, accounts: x.accounts, label: `${x.coachName} (${x.accounts})`, saleAt: x.soldAt, typedProfitCents: x.profitCents })),
    ),
  ]);
  return [...[...retail.values()].map((r) => r.dated), ...m.values(), ...b.values()].sort((x, y) => y.saleAt.getTime() - x.saleAt.getTime());
}

/** Totals of the newer orders for a window, the same figures the Overview shows. */
export async function newOrderTotals(db: Database, w?: DateWindow) {
  return sumProfit(await newOrders(db), w);
}

/**
 * Reconciliation by order, newest first: site, manual and bulk orders.
 * Newer orders get the shared actual-cost profit; older ones keep their
 * legacy figure, labelled, untouched.
 */
export async function orderReconciliation(db: Database, limit = 60): Promise<OrderFinanceRow[]> {
  const excluded = await excludedUserIds(db);
  const [fresh, retail, manual, bulk] = await Promise.all([
    newOrders(db),
    db
      .select({ id: orders.id, code: orders.orderCode, at: orders.paidAt, createdAt: orders.createdAt, status: orders.paymentStatus })
      .from(orders)
      .where(
        and(
          inArray(orders.paymentStatus, ["paid", "refunded"]),
          lt(orders.createdAt, NEW_ORDERS_FROM),
          excluded.length ? notInArray(orders.userId, excluded) : undefined,
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(limit),
    db.select().from(manualOrders).where(lt(manualOrders.createdAt, NEW_ORDERS_FROM)).orderBy(desc(manualOrders.soldAt)).limit(limit),
    db.select().from(bulkSales).where(and(lt(bulkSales.createdAt, NEW_ORDERS_FROM), countedBulkSale)).orderBy(desc(bulkSales.soldAt)).limit(limit),
  ]);
  const retailFin = await retailOrderFinance(db, retail.map((r) => r.id));
  const rows: OrderFinanceRow[] = fresh.map((o) => ({
    kind: o.kind,
    id: o.id,
    label: o.label,
    href: o.href,
    at: o.saleAt,
    profit: datedOrderProfit(o),
    typedProfitCents: o.typedProfitCents,
    legacyMarginCents: null,
    status: o.status,
  }));
  for (const r of retail) {
    const f = retailFin.get(r.id);
    if (!f) continue;
    rows.push({
      kind: "retail",
      id: r.id,
      label: r.code,
      href: `/admin/orders/${r.code}`,
      at: r.at ?? r.createdAt,
      profit: null,
      typedProfitCents: null,
      legacyMarginCents: f.profit.grossMarginCents,
      status: r.status === "refunded" ? "Refunded" : "Paid",
    });
  }
  for (const m of manual) {
    rows.push({ kind: "manual", id: m.id, label: m.customerName, href: `/admin/allocations/manual/${m.id}`, at: m.soldAt, profit: null, typedProfitCents: m.profitCents, legacyMarginCents: null, status: "Manual" });
  }
  for (const b of bulk) {
    rows.push({ kind: "bulk", id: b.id, label: `${b.coachName} (${b.accounts})`, href: `/admin/allocations/bulk/${b.id}`, at: b.soldAt, profit: null, typedProfitCents: b.profitCents, legacyMarginCents: null, status: "Bulk" });
  }
  return rows.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}

export type SupplierFinance = {
  supplierId: string;
  name: string;
  /** Cash recorded in the ledger (advances + payments), net of refunds. */
  cashPaidCents: number;
  creditsCents: number;
  receivedValueCents: number;
  advanceOutstandingCents: number;
  payableCents: number;
  unitsOwed: number;
  /** Actual cost of this supplier's accounts used on real orders (all kinds). */
  assignedCostCents: number;
  /** Accounts held for a payment link order that isn't paid, not handed over. Not in the cost on orders. */
  heldUnpaidUnits: number;
  heldUnpaidCostCents: number;
  assignedOnRefundedCents: number;
  accountsUsed: number;
  accountsReplaced: number;
  /** Cost per account that didn't need replacing. */
  replacementAdjustedCostCents: number | null;
  readyUnits: number;
  readyValueCents: number;
  pendingUnits: number;
  pendingValueCents: number;
  noCostUnits: number;
  oldestReadyDays: number | null;
  avgReadyAgeDays: number | null;
  reviewed: number;
  approvedRate: ReturnType<typeof rate>;
  rejectedRate: ReturnType<typeof rate>;
  poUnitsReceived: number;
  receiptCount: number;
  avgLeadDays: number | null;
};

/** Everything the Finance page shows per supplier. Test purchase orders, demo and test buyers are left out. */
export async function supplierFinance(db: Database, now: Date = new Date()): Promise<SupplierFinance[]> {
  const excluded = await excludedUserIds(db);
  const notExcluded = excluded.length ? notInArray(orders.userId, excluded) : undefined;
  // Stock held for a payment link order that isn't paid, and not handed
  // over, is not cost on an order yet. It is shown on its own line.
  const heldForUnpaid = sql`(${accountSlots.kind} = 'bulk' and ${accountSlots.deliveredAt} is null and exists (
    select 1 from ${bulkSales} b where b.id = ${accountSlots.bulkSaleId} and b.payment_status is not null and b.payment_status <> 'paid'
  ))`;
  const [sups, balances, retailCost, slotCost, heldCost, retailReplaced, slotReplaced, stock, receipts] = await Promise.all([
    db.select({ id: suppliers.id, name: suppliers.name, def: suppliers.defaultCostCents }).from(suppliers).orderBy(asc(suppliers.name)),
    supplierBalances(db),
    db
      .select({
        supplierId: deliverables.supplierId,
        n: count(),
        c: sql<number>`coalesce(sum(${deliverables.costCents}), 0)`,
        refunded: sql<number>`coalesce(sum(case when ${orders.paymentStatus} = 'refunded' then ${deliverables.costCents} else 0 end), 0)`,
      })
      .from(deliverables)
      .innerJoin(orders, eq(orders.id, deliverables.orderId))
      .where(and(isNotNull(deliverables.supplierId), isNotNull(deliverables.costCents), inArray(orders.paymentStatus, ["paid", "refunded"]), notExcluded))
      .groupBy(deliverables.supplierId),
    db
      .select({ supplierId: accountSlots.supplierId, n: count(), c: sql<number>`coalesce(sum(${accountSlots.unitCostCents}), 0)` })
      .from(accountSlots)
      .where(and(isNotNull(accountSlots.stockAccountId), inArray(accountSlots.kind, ["manual", "bulk"]), sql`not ${heldForUnpaid}`))
      .groupBy(accountSlots.supplierId),
    db
      .select({ supplierId: accountSlots.supplierId, n: count(), c: sql<number>`coalesce(sum(${accountSlots.unitCostCents}), 0)` })
      .from(accountSlots)
      .where(and(isNotNull(accountSlots.stockAccountId), heldForUnpaid))
      .groupBy(accountSlots.supplierId),
    db
      .select({ supplierId: deliverables.supplierId, n: count() })
      .from(deliverables)
      .innerJoin(orders, eq(orders.id, deliverables.orderId))
      .where(and(eq(deliverables.status, "replaced"), isNotNull(deliverables.supplierId), notExcluded))
      .groupBy(deliverables.supplierId),
    db
      .select({ supplierId: accountSlots.supplierId, n: count() })
      .from(accountSlots)
      .where(and(inArray(accountSlots.kind, ["manual", "bulk"]), sql`exists (select 1 from ${accountSlots} r where r.replaces_slot_id = ${accountSlots.id})`))
      .groupBy(accountSlots.supplierId),
    db
      .select({ supplierId: stockAccounts.supplierId, status: stockAccounts.reviewStatus, used: stockAccounts.used, cost: stockAccounts.unitCostCents, createdAt: stockAccounts.createdAt })
      .from(stockAccounts),
    db
      .select({ supplierId: purchaseOrders.supplierId, orderedAt: purchaseOrders.orderedAt, receivedOn: purchaseReceipts.receivedOn, units: sql<number>`(select count(*) from ${stockAccounts} where ${stockAccounts.purchaseReceiptId} = ${purchaseReceipts.id})` })
      .from(purchaseReceipts)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReceipts.purchaseOrderId))
      .where(eq(purchaseOrders.isTest, false)),
  ]);
  const by = <T extends { supplierId: string | null }>(rows: T[]) => new Map(rows.filter((r) => r.supplierId).map((r) => [r.supplierId!, r]));
  const rc = by(retailCost);
  const sc = by(slotCost);
  const hc = by(heldCost);
  const rr = by(retailReplaced);
  const sr = by(slotReplaced);

  return sups.map((s) => {
    const b = balances.get(s.id);
    const accountsUsed = Number(rc.get(s.id)?.n ?? 0) + Number(sc.get(s.id)?.n ?? 0);
    const assignedCostCents = Number(rc.get(s.id)?.c ?? 0) + Number(sc.get(s.id)?.c ?? 0);
    const accountsReplaced = Number(rr.get(s.id)?.n ?? 0) + Number(sr.get(s.id)?.n ?? 0);
    const good = accountsUsed - accountsReplaced;
    const mine = stock.filter((x) => x.supplierId === s.id);
    const ready = mine.filter((x) => x.status === "approved" && !x.used);
    const pending = mine.filter((x) => (x.status === "pending" || x.status === "legacy_unverified") && !x.used);
    const unitCost = (x: { cost: number | null }) => x.cost ?? s.def;
    const ages = ready.map((x) => daysBetween(x.createdAt, now));
    const approved = mine.filter((x) => x.status === "approved").length;
    const rejected = mine.filter((x) => x.status === "rejected").length;
    const reviewed = approved + rejected;
    const rec = receipts.filter((r) => r.supplierId === s.id && r.orderedAt);
    const leads = rec.map((r) => daysBetween(r.orderedAt!, new Date(`${r.receivedOn}T12:00:00Z`)));
    return {
      supplierId: s.id,
      name: s.name,
      cashPaidCents: (b?.cashPaidCents ?? 0) - (b?.refundsCents ?? 0),
      creditsCents: b?.creditsCents ?? 0,
      receivedValueCents: b?.receivedValueCents ?? 0,
      advanceOutstandingCents: b?.advanceOutstandingCents ?? 0,
      payableCents: b?.payableCents ?? 0,
      unitsOwed: b?.unitsOwed ?? 0,
      assignedCostCents,
      heldUnpaidUnits: Number(hc.get(s.id)?.n ?? 0),
      heldUnpaidCostCents: Number(hc.get(s.id)?.c ?? 0),
      assignedOnRefundedCents: Number(rc.get(s.id)?.refunded ?? 0),
      accountsUsed,
      accountsReplaced,
      replacementAdjustedCostCents: good > 0 ? Math.round(assignedCostCents / good) : null,
      readyUnits: ready.length,
      readyValueCents: ready.reduce((t, x) => t + (unitCost(x) ?? 0), 0),
      pendingUnits: pending.length,
      pendingValueCents: pending.reduce((t, x) => t + (unitCost(x) ?? 0), 0),
      noCostUnits: [...ready, ...pending].filter((x) => unitCost(x) == null).length,
      oldestReadyDays: ages.length ? Math.max(...ages) : null,
      avgReadyAgeDays: ages.length ? Math.round(ages.reduce((t, a) => t + a, 0) / ages.length) : null,
      reviewed,
      approvedRate: rate(approved, reviewed),
      rejectedRate: rate(rejected, reviewed),
      poUnitsReceived: rec.reduce((t, r) => t + Number(r.units), 0),
      receiptCount: rec.length,
      avgLeadDays: leads.length ? Math.round((leads.reduce((t, d) => t + d, 0) / leads.length) * 10) / 10 : null,
    };
  });
}

export type LowStockAlert = { productId: string; name: string; ready: number; minReady: number };

/** Products whose approved, unassigned stock is below the owner's threshold. */
export async function lowStock(db: Database): Promise<{ thresholds: { productId: string; name: string; ready: number; minReady: number }[]; alerts: LowStockAlert[] }> {
  const [prods, ready, th] = await Promise.all([
    db.select({ id: products.id, name: products.name }).from(products).orderBy(asc(products.sort)),
    db.select({ productId: stockAccounts.productId, n: count() }).from(stockAccounts).where(availableStock).groupBy(stockAccounts.productId),
    db.select().from(stockThresholds),
  ]);
  const readyBy = new Map(ready.map((r) => [r.productId, Number(r.n)]));
  const thBy = new Map(th.map((t) => [t.productId, t.minReady]));
  const thresholds = prods.map((p) => ({ productId: p.id, name: p.name, ready: readyBy.get(p.id) ?? 0, minReady: thBy.get(p.id) ?? 0 }));
  return { thresholds, alerts: thresholds.filter((t) => t.minReady > 0 && t.ready < t.minReady) };
}

export async function setLowStockThreshold(db: Pick<Database, "select" | "insert">, productId: string, minReady: number, userId: string | null) {
  if (!Number.isInteger(minReady) || minReady < 0 || minReady > 10_000) return false;
  const [p] = await db.select({ id: products.id }).from(products).where(eq(products.id, productId));
  if (!p) return false;
  await db
    .insert(stockThresholds)
    .values({ productId, minReady, updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: stockThresholds.productId, set: { minReady, updatedBy: userId, updatedAt: new Date() } });
  return true;
}

/** Totals across suppliers, for the Finance page header. */
export function financeTotals(rows: SupplierFinance[]) {
  const sum = (k: keyof SupplierFinance) => rows.reduce((t, r) => t + (typeof r[k] === "number" ? (r[k] as number) : 0), 0);
  return {
    cashPaidCents: sum("cashPaidCents"),
    assignedCostCents: sum("assignedCostCents"),
    advanceOutstandingCents: sum("advanceOutstandingCents"),
    payableCents: sum("payableCents"),
    readyValueCents: sum("readyValueCents"),
    readyUnits: sum("readyUnits"),
    pendingValueCents: sum("pendingValueCents"),
    pendingUnits: sum("pendingUnits"),
    unitsOwed: sum("unitsOwed"),
  };
}
