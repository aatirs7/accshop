import { formatMoney } from "@/lib/format";
import { FEES_EXCLUDED_NOTE, type OrderProfit } from "@/lib/finance/profit";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={strong ? "font-display text-base" : ""}>{value}</span>
    </div>
  );
}

/** In one line, what the figures rest on. */
function basisText(p: OrderProfit): string {
  if (p.costUnknown) return "Cost not known yet, so profit isn't counted. Add the number of accounts, pick a supplier with a cost, or assign stock.";
  if (p.reconciled) return "Costs confirmed: every cost is the actual stock cost.";
  if (p.costBasis === "entered") return "Estimated from the profit you entered. The actual cost takes over once stock is assigned to every account.";
  if (p.unassignedUnits > 0) return "Some costs estimated: accounts with no stock assigned yet are costed at the supplier's or product's set cost.";
  return "Some costs estimated: a replacement is still waiting for stock.";
}

/** What to do when the typed profit and the costs disagree. */
function conflictText(p: OrderProfit): string {
  const diff = `You entered ${formatMoney(p.enteredConflictCents ?? 0)}, the costs give ${formatMoney(p.grossMarginCents)}.`;
  if (p.costUnknown) return `You entered ${formatMoney(p.enteredConflictCents ?? 0)}, which doesn't fit the amount and the costs so far. Check the profit or the amount.`;
  return p.reconciled
    ? `${diff} The actual costs are used. If a cost is wrong, correct it on the stock account.`
    : `${diff} Your figure leaves no room for the accounts still without stock, so the costs are used. Check the profit or the amount.`;
}

/**
 * Profit for one order, from the same shared calculation as the Overview
 * and Supplier finance. Newer orders: from the actual cost of assigned
 * stock, with any estimate called out. Older orders: their legacy figure,
 * labelled and left as it was.
 */
export function ProfitCard(props: {
  profit: OrderProfit | null;
  /** Manual and bulk: the profit typed in when the order was logged. */
  typedProfitCents?: number | null;
  legacyNote?: string;
}) {
  const p = props.profit;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-center text-base">Profit</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {!p ? (
          <>
            {props.typedProfitCents != null && <Line label="Profit as you entered it" value={formatMoney(props.typedProfitCents)} strong />}
            <p className="text-center text-xs text-muted-foreground">{props.legacyNote ?? "An older sale, logged before per-account stock, so its profit is kept as entered."}</p>
          </>
        ) : (
          <>
            <p className="text-center text-xs text-muted-foreground">
              {basisText(p)}
            </p>
            <Line label="Revenue" value={formatMoney(p.revenueCents)} />
            <Line label={`Stock cost, actual (${p.assignedUnits} assigned)`} value={formatMoney(p.actualCostCents)} />
            {p.costBasis === "unknown" ? (
              <Line label="Stock cost, rest" value="Not known" />
            ) : (
              (p.unassignedUnits > 0 || p.estimatedCostCents > 0) && (
                <Line
                  label={`Stock cost, ${p.costBasis === "entered" ? "from your profit" : "estimated"}${p.unassignedUnits > 0 ? ` (${p.unassignedUnits} not assigned)` : ""}`}
                  value={formatMoney(p.estimatedCostCents)}
                />
              )
            )}
            <Line
              label={`Gross profit${p.reconciled || p.costBasis === "actual" ? "" : ", estimated"}`}
              value={p.costBasis === "unknown" ? "Not known" : formatMoney(p.grossMarginCents)}
              strong
            />
            {p.replacementCostCents > 0 && <Line label="Replacement cost (counted once)" value={`-${formatMoney(p.replacementCostCents)}`} />}
            {p.estimatedReplacementCents > 0 && <Line label="Replacement, estimated (no stock yet)" value={`-${formatMoney(p.estimatedReplacementCents)}`} />}
            {p.refundCents > 0 && <Line label="Refunded" value={`-${formatMoney(p.refundCents)}`} />}
            {p.commissionCents > 0 && <Line label="Commissions recorded" value={`-${formatMoney(p.commissionCents)}`} />}
            <Line label={`Profit before card fees and overhead${p.reconciled ? "" : ", estimated"}`} value={p.costBasis === "unknown" ? "Not known" : formatMoney(p.netContributionCents)} strong />
            {p.enteredConflictCents != null && (
              <p className="rounded-md border border-brand-warning/60 p-2 text-center text-xs text-brand-warning">{conflictText(p)}</p>
            )}
            {props.typedProfitCents != null && <Line label="Profit you entered" value={formatMoney(props.typedProfitCents)} />}
            <p className="text-center text-xs text-muted-foreground">{FEES_EXCLUDED_NOTE}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
