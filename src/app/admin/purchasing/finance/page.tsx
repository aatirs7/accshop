import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { formatDate, formatMoney } from "@/lib/format";
import { FEES_EXCLUDED_NOTE, SMALL_SAMPLE } from "@/lib/finance/profit";
import { NEW_ORDERS_FROM, financeTotals, lowStock, newOrders, orderReconciliation, supplierFinance } from "@/lib/finance/reports";
import { profitStatus, sumProfit } from "@/lib/finance/profit";
import { suggestedLevel } from "@/lib/admin/dashboard";
import { ThresholdForm } from "@/components/admin/purchasing";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { InventoryTabs } from "@/components/crm/section-tabs";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Supplier finance" };

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="text-center">
      <p className="font-display text-lg">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}

const pct = (r: { pct: number | null; small: boolean }) => (r.pct == null ? "no data" : `${r.pct}%`);

export default async function FinancePage() {
  await requireAdminPage();
  const [rows, stock, orders, fresh, week] = await Promise.all([supplierFinance(db), lowStock(db), orderReconciliation(db), newOrders(db), suggestedLevel(db)]);
  const t = financeTotals(rows);
  // Newer orders, all time: the same totals the Overview shows for them.
  const n = sumProfit(fresh);
  const active = rows.filter(
    (r) => r.accountsUsed || r.heldUnpaidUnits || r.cashPaidCents || r.readyUnits || r.pendingUnits || r.receivedValueCents || r.unitsOwed || r.reviewed,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        marker="finance"
        back={{ href: "/admin/purchasing", label: "Purchasing" }}
        title="Supplier finance"
        description="Cash you recorded as paid, kept apart from the cost of accounts used on orders. Test and demo orders and practice purchase orders are left out."
      />
      <InventoryTabs />

      {stock.alerts.length > 0 && (
        <div className="rounded-lg border border-brand-warning/60 p-4 text-center text-sm text-brand-warning">
          {stock.alerts.map((a) => `Low stock: ${a.ready} ${a.name} ready, alert level ${a.minReady}.`).join(" ")}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card><CardContent className="pt-6"><Figure label="Cash paid to suppliers (recorded)" value={formatMoney(t.cashPaidCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Stock cost on orders (COGS)" value={formatMoney(t.assignedCostCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Unused advances" value={formatMoney(t.advanceOutstandingCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Payable" value={formatMoney(t.payableCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label={`Ready stock value (${t.readyUnits} approved, unsold)`} value={formatMoney(t.readyValueCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label={`Pending review value (${t.pendingUnits})`} value={formatMoney(t.pendingValueCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Units owed by suppliers" value={String(t.unitsOwed)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Reconciliation" value="By supplier and order" note="below" /></CardContent></Card>
      </div>

      <SectionLabel>low-stock alerts (admin only)</SectionLabel>
      <Card>
        <CardContent className="space-y-3 pt-6">
          {stock.thresholds.map((th) => (
            <div key={th.productId} className="space-y-1 text-center">
              <p className="text-sm">{th.ready} {th.name} ready{th.minReady > 0 ? `, alert below ${th.minReady}` : ", no alert set"}</p>
              <ThresholdForm productId={th.productId} name={th.name} initial={th.minReady} />
            </div>
          ))}
          {week && (
            <p className="text-center text-sm">
              Suggested level: {week.level}. That is about a week of sales. The last 30 days had {week.accounts} accounts.
              <span className="block text-xs text-muted-foreground">Only a suggestion. Nothing changes until you save a level.</span>
            </p>
          )}
          <p className="text-center text-xs text-muted-foreground">Shown on Overview, Inventory and here. Nothing is sent to suppliers or customers.</p>
        </CardContent>
      </Card>

      <SectionLabel>by supplier</SectionLabel>
      {active.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">No supplier activity yet.</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {active.map((r) => (
            <Card key={r.supplierId}>
              <CardHeader>
                <CardTitle className="text-center text-base">{r.name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                  <Figure label="Cash paid (recorded)" value={formatMoney(r.cashPaidCents)} />
                  <Figure label="Received on purchase orders" value={formatMoney(r.receivedValueCents)} />
                  <Figure label="Unused advance" value={formatMoney(r.advanceOutstandingCents)} />
                  <Figure label="Payable" value={formatMoney(r.payableCents)} />
                  <Figure label="Units owed" value={String(r.unitsOwed)} />
                  <Figure label="Supplier credits" value={formatMoney(r.creditsCents)} />
                  <Figure
                    label={`Stock cost on orders (${r.accountsUsed} accounts)`}
                    value={formatMoney(r.assignedCostCents)}
                    note={r.assignedOnRefundedCents ? `${formatMoney(r.assignedOnRefundedCents)} of it on refunded orders` : undefined}
                  />
                  {r.heldUnpaidUnits > 0 && (
                    <Figure
                      label={`Held for unpaid payment links (${r.heldUnpaidUnits})`}
                      value={formatMoney(r.heldUnpaidCostCents)}
                      note="not in stock cost on orders until paid or delivered"
                    />
                  )}
                  <Figure
                    label="Cost per working account"
                    value={r.replacementAdjustedCostCents == null ? "no data" : formatMoney(r.replacementAdjustedCostCents)}
                    note={`${r.accountsReplaced} replaced${r.accountsUsed < SMALL_SAMPLE ? ", small sample" : ""}`}
                  />
                  <Figure label={`Ready stock (${r.readyUnits})`} value={formatMoney(r.readyValueCents)} />
                  <Figure label={`Pending review (${r.pendingUnits})`} value={formatMoney(r.pendingValueCents)} note={r.noCostUnits ? `${r.noCostUnits} with no cost set` : undefined} />
                  <Figure label="Oldest ready stock" value={r.oldestReadyDays == null ? "none" : `${r.oldestReadyDays} days`} note={r.avgReadyAgeDays == null ? undefined : `average ${r.avgReadyAgeDays} days`} />
                  <Figure
                    label="Lead time, order to delivery"
                    value={r.avgLeadDays == null ? "no data" : `${r.avgLeadDays} days`}
                    note={r.receiptCount ? `${r.receiptCount} ${r.receiptCount === 1 ? "delivery" : "deliveries"}, ${r.poUnitsReceived} units${r.receiptCount < 3 ? ", small sample" : ""}` : undefined}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4 border-t border-border/60 pt-4">
                  <Figure label="Approved in review" value={pct(r.approvedRate)} note={`of ${r.reviewed} reviewed${r.approvedRate.small ? ", small sample" : ""}`} />
                  <Figure label="Rejected in review" value={pct(r.rejectedRate)} note={`of ${r.reviewed} reviewed${r.rejectedRate.small ? ", small sample" : ""}`} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <SectionLabel>newer orders, all time</SectionLabel>
      <p className="text-center text-xs font-medium">{n.orders === 0 ? "No orders" : n.estimated ? "Some costs estimated" : "Costs confirmed"}</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card><CardContent className="pt-6"><Figure label={`Revenue (${n.orders} orders)`} value={formatMoney(n.revenueCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label={`Stock cost, actual (${n.assignedUnits} assigned)`} value={formatMoney(n.actualCostCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label={`Stock cost, estimated${n.unassignedUnits > 0 ? ` (${n.unassignedUnits} not assigned)` : ""}`} value={formatMoney(n.estimatedCostCents)} note={n.unknownOrders ? `${n.unknownOrders} not known, ${formatMoney(n.unresolvedCents)} left out of profit` : undefined} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Gross margin" value={formatMoney(n.grossMarginCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Replacements (counted once)" value={formatMoney(n.replacementCostCents + n.estimatedReplacementCents)} note={n.estimatedReplacementCents ? `${formatMoney(n.estimatedReplacementCents)} estimated` : undefined} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Refunds" value={formatMoney(n.refundCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Commissions recorded" value={formatMoney(n.commissionCents)} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Figure label="Profit before card fees and overhead" value={formatMoney(n.netContributionCents)} /></CardContent></Card>
      </div>

      <SectionLabel>by order, newest first</SectionLabel>
      <p className="text-center text-xs text-muted-foreground">
        Orders logged from {formatDate(NEW_ORDERS_FROM)}, 5pm New York time, use the actual stock cost, the same calculation as the Overview and each
        order page. Older sales keep their profit as entered, unchanged. {FEES_EXCLUDED_NOTE}
      </p>
      <ul className="space-y-2">
        {orders.map((o) => (
          <li key={`${o.kind}-${o.id}`}>
            <Link href={o.href} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3 hover:border-primary/60">
              <div className="min-w-0">
                <p className="truncate text-sm">{o.label}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {o.status} · {formatDate(o.at)}
                  {o.profit
                    ? ` · revenue ${formatMoney(o.profit.revenueCents)} · ${o.profit.costBasis === "unknown" ? "cost and profit not known" : `stock ${formatMoney(o.profit.cogsCents)} · margin ${formatMoney(o.profit.grossMarginCents)} · profit ${formatMoney(o.profit.netContributionCents)}`}${
                        o.typedProfitCents != null ? ` · you entered ${formatMoney(o.typedProfitCents)}` : ""
                      }`
                    : o.typedProfitCents != null
                      ? ` · profit as entered ${formatMoney(o.typedProfitCents)}`
                      : o.legacyMarginCents != null
                        ? ` · older sale, margin as recorded ${formatMoney(o.legacyMarginCents)}`
                        : ""}
                </p>
              </div>
              <Badge variant="outline" className="shrink-0">
                {o.profit ? profitStatus(o.profit) : o.typedProfitCents != null ? "As entered" : "Older sale"}
              </Badge>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
