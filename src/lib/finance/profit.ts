/**
 * Order profit, pure so every figure can be tested. Integer USD cents.
 *
 * - Stock cost (COGS) is the actual cost of the stock assigned to each
 *   original account. An account with no stock yet is costed at the default
 *   and marked estimated, so estimated and fully reconciled profit never mix
 *   silently.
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
  /** Default cost per account, used as the estimate for unassigned accounts. */
  estimateCents: number;
  /** Replacement charges from the ledger (actual cost; 0 for supplier-funded). */
  replacementCostCents: number;
  /** Replacement accounts still waiting for stock: estimated at the default. */
  pendingReplacements: number;
  refundCents: number;
  commissionCents: number;
};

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
  /** True when every cost is actual (no estimate in it). */
  reconciled: boolean;
};

export const FEES_EXCLUDED_NOTE = "Card and payment fees aren't recorded, so they are not taken off.";

export function orderProfit(i: OrderProfitInput): OrderProfit {
  const assigned = i.accountCosts.filter((c): c is number => c != null);
  const unassignedUnits = i.accountCosts.length - assigned.length;
  const actualCostCents = assigned.reduce((t, c) => t + c, 0);
  const estimatedCostCents = unassignedUnits * i.estimateCents;
  const cogsCents = actualCostCents + estimatedCostCents;
  const grossMarginCents = i.revenueCents - cogsCents;
  const estimatedReplacementCents = i.pendingReplacements * i.estimateCents;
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
    reconciled: unassignedUnits === 0 && i.pendingReplacements === 0,
  };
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
