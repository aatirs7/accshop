/**
 * Order profit, pure so every figure can be tested. Integer USD cents.
 *
 * - Stock cost (COGS) is the actual cost of the stock assigned to each
 *   original account. An account with no stock yet is costed at the
 *   supplier's or product's configured cost and marked estimated, so
 *   estimated and fully reconciled profit never mix silently.
 * - A gross profit the owner typed on a manual order stands in for the
 *   estimate until every account has an actual cost: the stock cost still
 *   unknown is revenue minus that profit minus the actual cost so far. Once
 *   every cost is actual the typed figure changes nothing, and a difference
 *   is reported, not hidden.
 * - When neither a cost nor a typed profit is known, the sale is unresolved:
 *   it counts in revenue and never as profit.
 * - Gross margin = revenue - stock cost.
 * - Net contribution = gross margin - replacement cost - verified deductions.
 *   Replacement cost comes from the replacements ledger, one charge per
 *   replacement account, so it is counted exactly once. Cash paid to
 *   suppliers is never added on top: that is the same money as stock cost,
 *   seen from the supplier side.
 * - Only deductions the system actually recorded are taken off: refunds
 *   (refunded orders) and partner/affiliate commissions that were not
 *   reversed. Card and payment processing fees are not recorded anywhere,
 *   so they are excluded and labelled as such.
 */

export type OrderProfitInput = {
  revenueCents: number;
  /** One entry per original account: its actual cost, or null when no stock is assigned yet. */
  accountCosts: (number | null)[];
  /** Configured cost per account, the estimate for unassigned accounts. Null when none is configured. */
  estimateCents: number | null;
  /** Replacement charges from the ledger (actual cost; 0 for supplier-funded). */
  replacementCostCents: number;
  /** Replacement accounts still waiting for stock: estimated at the default. */
  pendingReplacements: number;
  refundCents: number;
  commissionCents: number;
  /** A manual order whose number of accounts was never recorded: its stock cost can't be estimated or reconciled. */
  accountsUnknown?: boolean;
  /** Gross profit the owner typed on a manual order (0 is a real zero), or null when left blank. */
  enteredGrossCents?: number | null;
};

/**
 * Where the stock cost comes from:
 * actual: every cost is the assigned stock's. entered: worked back from the
 * gross profit the owner typed. configured: supplier or product cost for the
 * accounts with no stock. unknown: nothing to go on.
 */
export type CostBasis = "actual" | "entered" | "configured" | "unknown";

export type OrderProfit = {
  revenueCents: number;
  units: number;
  assignedUnits: number;
  unassignedUnits: number;
  actualCostCents: number;
  estimatedCostCents: number;
  cogsCents: number;
  grossMarginCents: number;
  replacementCostCents: number;
  estimatedReplacementCents: number;
  refundCents: number;
  commissionCents: number;
  netContributionCents: number;
  /** Revenue left out of profit because its stock cost isn't known. */
  unresolvedCents: number;
  /** The sale's stock cost, or a waiting replacement's, isn't known. */
  costUnknown: boolean;
  costBasis: CostBasis;
  /** A typed profit the costs don't agree with; the costs are used. */
  enteredConflictCents: number | null;
  /** True when every cost is actual (no estimate in it). */
  reconciled: boolean;
};

export const FEES_EXCLUDED_NOTE = "Card and processor fees and overhead aren't recorded, so they are not taken off.";

export function orderProfit(i: OrderProfitInput): OrderProfit {
  const assigned = i.accountCosts.filter((c): c is number => c != null);
  const unassignedUnits = i.accountCosts.length - assigned.length;
  const actualCostCents = assigned.reduce((t, c) => t + c, 0);
  const allActual = unassignedUnits === 0 && !i.accountsUnknown;
  const entered = i.enteredGrossCents ?? null;

  let costBasis: CostBasis = "actual";
  let estimatedCostCents = 0;
  let enteredConflictCents: number | null = null;
  if (allActual) {
    if (entered != null && entered !== i.revenueCents - actualCostCents) enteredConflictCents = entered;
  } else {
    // What the typed profit leaves for the accounts with no actual cost yet.
    const left = entered == null ? null : i.revenueCents - entered - actualCostCents;
    // With some stock assigned, nothing left (or less) would mean the rest cost nothing: not believable.
    if (left != null && (assigned.length ? left > 0 : left >= 0)) {
      costBasis = "entered";
      estimatedCostCents = left;
    } else {
      if (entered != null) enteredConflictCents = entered;
      if (i.accountsUnknown || i.estimateCents == null) costBasis = "unknown";
      else {
        costBasis = "configured";
        estimatedCostCents = unassignedUnits * i.estimateCents;
      }
    }
  }
  const cogsCents = actualCostCents + estimatedCostCents;
  const unresolvedCents = costBasis === "unknown" ? Math.max(0, i.revenueCents - actualCostCents) : 0;
  const grossMarginCents = i.revenueCents - cogsCents - unresolvedCents;
  const estimatedReplacementCents = i.pendingReplacements * (i.estimateCents ?? 0);
  return {
    revenueCents: i.revenueCents,
    units: i.accountCosts.length,
    assignedUnits: assigned.length,
    unassignedUnits,
    actualCostCents,
    estimatedCostCents,
    cogsCents,
    grossMarginCents,
    replacementCostCents: i.replacementCostCents,
    estimatedReplacementCents,
    refundCents: i.refundCents,
    commissionCents: i.commissionCents,
    netContributionCents:
      grossMarginCents - i.replacementCostCents - estimatedReplacementCents - i.refundCents - i.commissionCents,
    unresolvedCents,
    costUnknown: costBasis === "unknown" || (i.pendingReplacements > 0 && i.estimateCents == null),
    costBasis,
    enteredConflictCents,
    reconciled: allActual && i.pendingReplacements === 0,
  };
}

/* ------------------------------------------------------------------ */
/* One calculation for every view: Overview, order pages and Finance.  */
/* ------------------------------------------------------------------ */

/** Window on a date, `to` exclusive, either end optional (same as the Overview picker). */
export type DateWindow = { from?: Date; to?: Date };

export function inWindow(at: Date, w?: DateWindow): boolean {
  if (w?.from && at.getTime() < w.from.getTime()) return false;
  if (w?.to && at.getTime() >= w.to.getTime()) return false;
  return true;
}

/**
 * An order from the cutoff on, with each money line dated so a period can
 * take the part that belongs to it. The sale (revenue, stock cost,
 * commissions and the refund) belongs to the day of the sale; a replacement
 * belongs to the day it was charged, or, while it waits for stock, the day
 * it was made. Each line belongs to exactly one day, so a period never
 * counts it twice and all time adds up to the order's own figure.
 */
export type DatedOrder = {
  kind: "retail" | "manual" | "bulk";
  id: string;
  label: string;
  href: string;
  saleAt: Date;
  /** 0 on a manual sale nobody recorded a number for. */
  accountsSold: number;
  /** Manual and bulk: the profit typed in, null when left blank. */
  typedProfitCents: number | null;
  /** Manual: the typed profit stands in for costs that aren't known yet. */
  typedIsProvisional?: boolean;
  status: string;
  revenueCents: number;
  accountCosts: (number | null)[];
  estimateCents: number | null;
  refundCents: number;
  commissionCents: number;
  /** cents null: no stock yet, estimated at the configured cost. */
  replacements: { at: Date; cents: number | null }[];
  accountsUnknown?: boolean;
};

/** The order's profit, limited to the lines dated inside the window (all of them when no window). */
export function datedOrderProfit(o: DatedOrder, w?: DateWindow): OrderProfit {
  const sale = inWindow(o.saleAt, w);
  const reps = o.replacements.filter((r) => inWindow(r.at, w));
  return orderProfit({
    revenueCents: sale ? o.revenueCents : 0,
    accountCosts: sale ? o.accountCosts : [],
    estimateCents: o.estimateCents,
    replacementCostCents: reps.reduce((t, r) => t + (r.cents ?? 0), 0),
    pendingReplacements: reps.filter((r) => r.cents == null).length,
    refundCents: sale ? o.refundCents : 0,
    commissionCents: sale ? o.commissionCents : 0,
    accountsUnknown: sale && o.accountsUnknown,
    enteredGrossCents: sale && o.typedIsProvisional ? o.typedProfitCents : null,
  });
}

export type ProfitTotals = Omit<OrderProfit, "reconciled" | "costUnknown" | "costBasis" | "enteredConflictCents"> & {
  /** Orders whose stock cost isn't known; their revenue is not counted as profit. */
  unknownOrders: number;
  siteOrders: number;
  manualOrders: number;
  bulkOrders: number;
  accountsSold: number;
  /** Orders (or later replacements) with a line in the window. */
  orders: number;
  /** Some cost in the total is an estimate. */
  estimated: boolean;
};

/** Adds up the dated orders for a window, with the same definitions as one order. */
export function sumProfit(list: DatedOrder[], w?: DateWindow): ProfitTotals {
  const t: ProfitTotals = {
    revenueCents: 0,
    units: 0,
    assignedUnits: 0,
    unassignedUnits: 0,
    actualCostCents: 0,
    estimatedCostCents: 0,
    cogsCents: 0,
    grossMarginCents: 0,
    replacementCostCents: 0,
    estimatedReplacementCents: 0,
    refundCents: 0,
    commissionCents: 0,
    netContributionCents: 0,
    unresolvedCents: 0,
    unknownOrders: 0,
    siteOrders: 0,
    manualOrders: 0,
    bulkOrders: 0,
    accountsSold: 0,
    orders: 0,
    estimated: false,
  };
  for (const o of list) {
    const sale = inWindow(o.saleAt, w);
    const hasRep = o.replacements.some((r) => inWindow(r.at, w));
    if (!sale && !hasRep) continue;
    const p = datedOrderProfit(o, w);
    t.orders += 1;
    if (sale) {
      if (o.kind === "retail") t.siteOrders += 1;
      else if (o.kind === "manual") t.manualOrders += 1;
      else t.bulkOrders += 1;
      t.accountsSold += o.accountsSold;
    }
    t.revenueCents += p.revenueCents;
    t.units += p.units;
    t.assignedUnits += p.assignedUnits;
    t.unassignedUnits += p.unassignedUnits;
    t.actualCostCents += p.actualCostCents;
    t.estimatedCostCents += p.estimatedCostCents;
    t.cogsCents += p.cogsCents;
    t.grossMarginCents += p.grossMarginCents;
    t.replacementCostCents += p.replacementCostCents;
    t.estimatedReplacementCents += p.estimatedReplacementCents;
    t.refundCents += p.refundCents;
    t.commissionCents += p.commissionCents;
    t.netContributionCents += p.netContributionCents;
    t.unresolvedCents += p.unresolvedCents;
    if (p.costUnknown) t.unknownOrders += 1;
    if (!p.reconciled) t.estimated = true;
  }
  return t;
}

/** Orders logged before the cutoff, exactly as the Overview always added them up. */
export type LegacyTotals = {
  /** Paid site orders (refunded ones never counted). */
  siteRevenueCents: number;
  /** Site revenue minus recorded or default account cost. */
  siteMarginCents: number;
  siteOrders: number;
  siteAccounts: number;
  bulkRevenueCents: number;
  bulkTypedProfitCents: number;
  bulkOrders: number;
  bulkAccounts: number;
  manualRevenueCents: number;
  manualTypedProfitCents: number;
  manualOrders: number;
  /** Replacement costs not tied to an order from the cutoff on. */
  replacementCents: number;
};

export type OverviewProfit = {
  /** Revenue after refunds: legacy paid orders plus newer orders minus their refunds. */
  revenueCents: number;
  /** Legacy profit as before: site margin plus typed profit minus legacy replacements. */
  legacyProfitCents: number;
  /** Newer orders: the shared calculation. */
  fresh: ProfitTotals;
  /** Legacy profit plus newer orders' net contribution. */
  contributionCents: number;
  orders: { site: number; manual: number; bulk: number; accounts: number };
  hasLegacy: boolean;
  basis: string;
};

export function overviewProfit(legacy: LegacyTotals, fresh: ProfitTotals): OverviewProfit {
  const legacyProfitCents = legacy.siteMarginCents + legacy.bulkTypedProfitCents + legacy.manualTypedProfitCents - legacy.replacementCents;
  const hasLegacy =
    legacy.siteOrders + legacy.bulkOrders + legacy.manualOrders > 0 || legacy.replacementCents !== 0;
  return {
    revenueCents: legacy.siteRevenueCents + legacy.bulkRevenueCents + legacy.manualRevenueCents + fresh.revenueCents - fresh.refundCents,
    legacyProfitCents,
    fresh,
    contributionCents: legacyProfitCents + fresh.netContributionCents,
    orders: {
      site: legacy.siteOrders + fresh.siteOrders,
      manual: legacy.manualOrders + fresh.manualOrders,
      bulk: legacy.bulkOrders + fresh.bulkOrders,
      accounts: legacy.siteAccounts + legacy.bulkAccounts + fresh.accountsSold,
    },
    hasLegacy,
    basis: basisLabel({ legacy: hasLegacy, fresh: fresh.orders > 0, estimated: fresh.estimated }),
  };
}

/** One order's label. */
export function profitStatus(p: Pick<OrderProfit, "reconciled" | "costUnknown" | "costBasis">): string {
  if (p.costUnknown) return "Cost not known";
  if (p.reconciled) return "Costs confirmed";
  return p.costBasis === "entered" ? "Estimated from your profit" : "Some costs estimated";
}

/** What a total is made of, said plainly so a mix is never read as fully reconciled. */
export function basisLabel(x: { legacy: boolean; fresh: boolean; estimated: boolean }): string {
  const now = x.estimated ? "Estimated" : "Reconciled";
  if (x.legacy && x.fresh) return `Mixed: Legacy (typed) and ${now}`;
  if (x.legacy) return "Legacy (typed)";
  if (x.fresh) return now;
  return "No orders";
}

/** Marks small samples so a rate from three accounts isn't read as a trend. */
export const SMALL_SAMPLE = 10;

export function rate(part: number, whole: number): { pct: number | null; small: boolean } {
  if (whole <= 0) return { pct: null, small: true };
  return { pct: Math.round((part / whole) * 1000) / 10, small: whole < SMALL_SAMPLE };
}

export function daysBetween(a: Date, b: Date): number {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000));
}
