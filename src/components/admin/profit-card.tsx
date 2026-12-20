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
              {p.reconciled
                ? "Costs confirmed: every cost is the actual stock cost."
                : p.units === 0
                  ? "Estimated: no accounts are set up yet, so no stock cost is counted."
                  : "Some costs estimated: accounts with no stock assigned yet are costed at the default."}
            </p>
            <Line label="Revenue" value={formatMoney(p.revenueCents)} />
            <Line label={`Stock cost, actual (${p.assignedUnits} assigned)`} value={formatMoney(p.actualCostCents)} />
            {p.unassignedUnits > 0 && <Line label={`Stock cost, estimated (${p.unassignedUnits} not assigned)`} value={formatMoney(p.estimatedCostCents)} />}
            <Line label="Gross margin" value={formatMoney(p.grossMarginCents)} strong />
            {p.replacementCostCents > 0 && <Line label="Replacement cost (counted once)" value={`-${formatMoney(p.replacementCostCents)}`} />}
            {p.estimatedReplacementCents > 0 && <Line label="Replacement, estimated (no stock yet)" value={`-${formatMoney(p.estimatedReplacementCents)}`} />}
            {p.refundCents > 0 && <Line label="Refunded" value={`-${formatMoney(p.refundCents)}`} />}
            {p.commissionCents > 0 && <Line label="Commissions recorded" value={`-${formatMoney(p.commissionCents)}`} />}
            <Line label={`Profit before card fees and overhead${p.reconciled ? "" : ", estimated"}`} value={formatMoney(p.netContributionCents)} strong />
            {props.typedProfitCents != null && <Line label="Profit you typed (reference only)" value={formatMoney(props.typedProfitCents)} />}
            <p className="text-center text-xs text-muted-foreground">{FEES_EXCLUDED_NOTE}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
