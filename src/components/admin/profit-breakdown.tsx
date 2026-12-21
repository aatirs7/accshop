import { formatDate, formatMoney } from "@/lib/format";
import {
  FEES_EXCLUDED_NOTE,
  datedOrderProfit,
  profitStatus,
  type DatedOrder,
  type OverviewProfit,
} from "@/lib/finance/profit";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { basisNote } from "@/lib/admin/dashboard";

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={strong ? "font-display text-base" : ""}>{value}</span>
    </div>
  );
}

const minus = (cents: number) => `-${formatMoney(cents)}`;

/** One column of the Overview breakdown: a window's newer orders, legacy orders and the total. */
function Column({ title, p }: { title: string; p: OverviewProfit }) {
  const f = p.fresh;
  return (
    <div className="space-y-2">
      <p className="text-center font-mono text-[11px] uppercase tracking-[0.15em] text-muted-foreground">{title}</p>
      <p className="text-center text-xs font-medium">{basisNote(p).short}</p>

      <p className="pt-2 text-center text-xs text-muted-foreground">Newer orders, from stock cost</p>
      {f.orders === 0 ? (
        <p className="text-center text-xs text-muted-foreground">None in this window.</p>
      ) : (
        <>
          <Line label="Revenue" value={formatMoney(f.revenueCents)} />
          <Line label={`Stock cost, actual (${f.assignedUnits} assigned)`} value={minus(f.actualCostCents)} />
          {(f.unassignedUnits > 0 || f.estimatedCostCents > 0) && (
            <Line label={`Stock cost, estimated${f.unassignedUnits > 0 ? ` (${f.unassignedUnits} not assigned)` : ""}`} value={minus(f.estimatedCostCents)} />
          )}
          {f.unresolvedCents > 0 && <Line label={`Left out, cost not known (${f.unknownOrders} ${f.unknownOrders === 1 ? "order" : "orders"})`} value={minus(f.unresolvedCents)} />}
          <Line label="Gross margin" value={formatMoney(f.grossMarginCents)} strong />
          {f.replacementCostCents > 0 && <Line label="Replacements (counted once)" value={minus(f.replacementCostCents)} />}
          {f.estimatedReplacementCents > 0 && (
            <Line label="Replacements, estimated (no stock yet)" value={minus(f.estimatedReplacementCents)} />
          )}
          {f.refundCents > 0 && <Line label="Refunds" value={minus(f.refundCents)} />}
          {f.commissionCents > 0 && <Line label="Commissions recorded" value={minus(f.commissionCents)} />}
          <Line label={`Profit on newer orders${f.estimated ? ", some costs estimated" : ", costs confirmed"}`} value={formatMoney(f.netContributionCents)} strong />
        </>
      )}

      {p.hasLegacy && (
        <>
          <p className="pt-2 text-center text-xs text-muted-foreground">Older sales, profit as you entered it</p>
          <Line label="Profit as entered" value={formatMoney(p.legacyProfitCents)} />
        </>
      )}

      <div className="border-t border-border/60 pt-2">
        <Line label="Profit before card fees and overhead" value={formatMoney(p.contributionCents)} strong />
      </div>
    </div>
  );
}

/**
 * How the Overview's contribution is made up, for the picked window and all
 * time. Newer orders use the same calculation as each order's Profit card
 * and Supplier finance; older orders keep their legacy figure.
 */
export function OverviewProfitCard(props: { periodLabel: string; period: OverviewProfit; all: OverviewProfit; cutoff: Date; title?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-center text-base">{props.title ?? "How profit is made up"}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-8 md:grid-cols-2">
          <Column title={props.periodLabel} p={props.period} />
          <Column title="All time" p={props.all} />
        </div>
        <details className="group mx-auto max-w-3xl rounded-lg border border-border/60 px-4 py-3 text-center">
          <summary className="cursor-pointer list-none text-xs font-medium text-muted-foreground hover:text-foreground">How this is worked out</summary>
          <div className="mt-3 space-y-1 text-xs text-muted-foreground">
            <p className="font-medium text-foreground/80">
              Words used below: contribution is the profit shown on the Overview. Reconciled is shown as costs confirmed. Older orders are
              shown as older sales, profit as entered.
            </p>
            <p>
              Newer orders are those logged from {formatDate(props.cutoff)}, 5pm New York time. Gross margin is revenue minus stock cost.
              Contribution then takes off replacements, refunds and commissions that were recorded, each once.
            </p>
            <p>
              Estimated means some accounts have no stock assigned yet. They are costed from the profit you entered on a manual sale, or else at
              the supplier&apos;s or product&apos;s set cost. A sale whose cost isn&apos;t known counts in revenue and is left out of profit. Reconciled means every cost is the actual
              stock cost. Older orders keep the profit typed in, or the site margin, exactly as before.
            </p>
            <p>
              A sale, its refund and its commissions count on the day of the sale. A replacement counts on the day it was charged. {FEES_EXCLUDED_NOTE}
            </p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

/** Profit cell on the Overview's manual and bulk lists. */
export function OrderProfitCell({ order, typedProfitCents }: { order: DatedOrder | undefined; typedProfitCents: number | null }) {
  if (!order) {
    return (
      <div className="leading-tight">
        <span className="font-medium text-brand-gold">{typedProfitCents ? formatMoney(typedProfitCents) : "not typed"}</span>
        <span className="block text-[11px] text-muted-foreground">As entered</span>
      </div>
    );
  }
  const p = datedOrderProfit(order);
  return (
    <div className="leading-tight">
      <span className="font-medium text-brand-gold">{p.costBasis === "unknown" ? "Not known" : formatMoney(p.netContributionCents)}</span>
      <span className="block text-[11px] text-muted-foreground">{profitStatus(p)}</span>
      {p.enteredConflictCents != null && <span className="block text-[11px] text-brand-warning">You entered {formatMoney(p.enteredConflictCents)}</span>}
      {typedProfitCents != null && p.enteredConflictCents == null && <span className="sr-only">You entered {formatMoney(typedProfitCents)}</span>}
    </div>
  );
}
