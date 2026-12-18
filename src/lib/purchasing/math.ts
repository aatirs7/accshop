/**
 * Purchasing arithmetic, kept pure so every figure can be tested without a
 * database. All money is integer USD cents.
 *
 * The rules, so nothing is counted twice:
 * - The shop owes a supplier only for accepted (approved) units, at the
 *   purchase order's agreed unit price. Pending units are in hand but not
 *   owed yet; rejected units are never owed.
 * - Money moves only through the ledger: advances and payments are cash to
 *   the supplier, refunds are cash back, credits are supplier credit notes.
 *   A rejected unit's outcome changes how many units are still owed, never
 *   the money, so a refund is counted when it is recorded in the ledger and
 *   not again through the outcome.
 * - Settled = cash paid - refunds + credits. If settled is more than the
 *   value received, the difference is an unused advance (the supplier holds
 *   our money); if less, it is payable.
 */

export const PO_STATUSES = ["draft", "ordered", "partial", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const PAYMENT_KINDS = ["advance", "payment", "refund", "credit"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export const UNIT_OUTCOMES = ["replace", "credit", "refund", "write_off"] as const;
export type UnitOutcome = (typeof UNIT_OUTCOMES)[number];

export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = {
  advance: "Advance (before delivery)",
  payment: "Payment",
  refund: "Refund from supplier",
  credit: "Supplier credit note",
};

export const OUTCOME_LABEL: Record<UnitOutcome, string> = {
  replace: "Supplier replaces it (still owed)",
  credit: "Not replaced, kept as supplier credit",
  refund: "Not replaced, refund expected",
  write_off: "Not replaced, written off",
};

export const STATUS_LABEL: Record<PoStatus, string> = {
  draft: "Draft",
  ordered: "Ordered",
  partial: "Partly received",
  received: "Received",
  cancelled: "Cancelled",
};

export type UnitCounts = {
  /** Linked to a delivery on this order, any review state. */
  submitted: number;
  pending: number;
  accepted: number;
  rejected: number;
};

export type OutcomeCounts = Record<UnitOutcome, number>;

export type LedgerTotals = {
  /** Advances + payments, after reversals. */
  cashOut: number;
  /** Refunds received, after reversals. */
  cashIn: number;
  /** Supplier credit notes, after reversals. */
  credits: number;
};

export const emptyOutcomes = (): OutcomeCounts => ({ replace: 0, credit: 0, refund: 0, write_off: 0 });
export const emptyLedger = (): LedgerTotals => ({ cashOut: 0, cashIn: 0, credits: 0 });

/** Sums ledger rows (reversal rows carry negative amounts). */
export function ledgerTotals(rows: { kind: string; amountCents: number }[]): LedgerTotals {
  const t = emptyLedger();
  for (const r of rows) {
    if (r.kind === "advance" || r.kind === "payment") t.cashOut += r.amountCents;
    else if (r.kind === "refund") t.cashIn += r.amountCents;
    else if (r.kind === "credit") t.credits += r.amountCents;
  }
  return t;
}

export function settledCents(l: LedgerTotals): number {
  return l.cashOut - l.cashIn + l.credits;
}

/** Splits a settled amount against received value into advance or payable. */
export function balance(settled: number, receivedValue: number) {
  return {
    advanceOutstandingCents: Math.max(0, settled - receivedValue),
    payableCents: Math.max(0, receivedValue - settled),
  };
}

export type PoFigures = {
  /** Units still expected from the supplier. */
  unitsOwed: number;
  /** Units the order now covers: ordered - cancelled - rejected units not being replaced. */
  unitsExpected: number;
  rejectedNotReplaced: number;
  rejectedAwaitingOutcome: number;
  receivedValueCents: number;
  /** Value of the units the order still covers, at the agreed price. */
  committedValueCents: number;
  cashPaidCents: number;
  refundsCents: number;
  creditsCents: number;
  settledCents: number;
  advanceOutstandingCents: number;
  payableCents: number;
  /** Still to pay to cover every expected unit (prepay view). */
  remainingToPayCents: number;
};

export function poFigures(po: {
  units: number;
  unitPriceCents: number;
  unitsCancelled: number;
  counts: UnitCounts;
  outcomes: OutcomeCounts;
  ledger: LedgerTotals;
}): PoFigures {
  const rejectedNotReplaced = po.outcomes.credit + po.outcomes.refund + po.outcomes.write_off;
  const withOutcome = rejectedNotReplaced + po.outcomes.replace;
  const unitsExpected = Math.max(0, po.units - po.unitsCancelled - rejectedNotReplaced);
  const unitsOwed = Math.max(0, unitsExpected - po.counts.accepted - po.counts.pending);
  const receivedValueCents = po.counts.accepted * po.unitPriceCents;
  const committedValueCents = unitsExpected * po.unitPriceCents;
  const settled = settledCents(po.ledger);
  return {
    unitsOwed,
    unitsExpected,
    rejectedNotReplaced,
    rejectedAwaitingOutcome: Math.max(0, po.counts.rejected - withOutcome),
    receivedValueCents,
    committedValueCents,
    cashPaidCents: po.ledger.cashOut,
    refundsCents: po.ledger.cashIn,
    creditsCents: po.ledger.credits,
    settledCents: settled,
    ...balance(settled, receivedValueCents),
    remainingToPayCents: Math.max(0, committedValueCents - settled),
  };
}

/**
 * Status from what has arrived. Draft and cancelled are set by hand and
 * stay; an ordered order becomes partial once anything arrives and received
 * once every expected unit is accepted.
 */
export function derivedStatus(stored: string, counts: UnitCounts, f: Pick<PoFigures, "unitsExpected">): PoStatus {
  if (stored === "draft" || stored === "cancelled") return stored;
  if (f.unitsExpected > 0 && counts.accepted >= f.unitsExpected) return "received";
  if (counts.submitted > 0) return "partial";
  return "ordered";
}

/** Parses "1,050.50" or "$210" into cents; null if not a positive amount. */
export function dollarsToCents(input: string, max = 10_000_000): number | null {
  const t = String(input ?? "").replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return cents > 0 && cents <= max * 100 ? cents : null;
}
