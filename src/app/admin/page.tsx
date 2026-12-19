import { auth } from "@/lib/auth";
import {
  commissionSummary,
  legacyTotals,
  railMix,
  recentBulkSales,
  recentManualOrders,
  recentReplacements,
  sourceMix,
  topCustomers,
} from "@/lib/db/queries/reporting";
import { deleteBulkSale } from "@/actions/admin/bulk-sales";
import { deleteManualOrder } from "@/actions/admin/manual-orders";
import { deleteReplacement } from "@/actions/admin/replacements";
import { formatDate, formatMoney } from "@/lib/format";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import {
  parseMetricsRange,
  rangeLabel,
  type MetricsRange,
} from "@/lib/admin/metrics-range";
import { MetricsRangePicker } from "@/components/admin/metrics-range-picker";
import { ActionButton } from "@/components/admin/action-button";
import { BulkSaleForm } from "@/components/admin/bulk-sale-form";
import { ManualOrderForm } from "@/components/admin/manual-order-form";
import {
  EditBulkSaleButton,
  EditManualOrderButton,
} from "@/components/admin/edit-entry-buttons";
import { OverviewReplacementForm } from "@/components/admin/account-slot";
import Link from "next/link";
import { db } from "@/lib/db";
import {
  availableStockOptions,
  replaceableAccounts,
  suspectedDuplicateReplacements,
} from "@/lib/inventory/slots";
import { stockOptionLabels } from "@/lib/inventory/slot-view";
import { markDuplicateReviewedAction } from "@/actions/admin/slots";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/crm/page-header";
import { MetricCard, type MetricAccent } from "@/components/crm/metric-card";
import { LiveMoney } from "@/components/crm/live-money";
import { DashboardLive } from "@/components/crm/dashboard-live";
import { LowStockBanner } from "@/components/admin/low-stock-banner";
import { NEW_ORDERS_FROM, lowStock, newOrders } from "@/lib/finance/reports";
import { overviewProfit, sumProfit } from "@/lib/finance/profit";
import { OverviewProfitCard, OrderProfitCell } from "@/components/admin/profit-breakdown";
import { env } from "@/lib/env";
import { wholesaleFormData } from "@/lib/wholesale/form-data";
import { STATUS_LABEL, payPath, wholesaleSummaries } from "@/lib/wholesale/store";
import { CopyLinkButton, WholesaleLinkForm } from "@/components/admin/wholesale";

function Stat({ label, value, hint, accent }: { label: string; value: React.ReactNode; hint?: React.ReactNode; accent?: MetricAccent }) {
  return <MetricCard label={label} value={value} sub={hint} accent={accent} />;
}

/**
 * Prefer the YYYY-MM-DD the owner picked over the timestamp: the timestamp
 * is their local midnight, which the server (UTC) could format as the
 * previous day.
 */
function formatDay(day: string | undefined, fallback: Date | undefined): string {
  if (day) {
    const [y, m, d] = day.split("-").map(Number);
    return formatDate(new Date(Date.UTC(y, m - 1, d, 12)));
  }
  return fallback ? formatDate(fallback) : "";
}

function describeRange(range: MetricsRange): string {
  if (range.preset === "all")
    return "Every paid order, manual order, and bulk order since launch.";
  if (range.preset === "custom") {
    // `to` is exclusive (midnight after the chosen end day), so step back
    // to show the day the owner actually picked.
    const endDay = range.to ? new Date(range.to.getTime() - 1) : undefined;
    const start = formatDay(range.fromDay, range.from);
    const end = formatDay(range.toDay, endDay);
    if (start && end) return `Orders and bulk orders from ${start} to ${end}.`;
    if (start) return `Orders and bulk orders since ${start}.`;
    if (end) return `Orders and bulk orders up to ${end}.`;
  }
  return `Paid orders, manual orders, and bulk orders in the ${rangeLabel(range)}.`;
}

/** "12 orders · 2 bulk · 1 manual · 20 accounts" under a revenue stat. */
function countsHint(o: { site: number; bulk: number; manual: number; accounts: number }, refundCents: number): string {
  const base = `${o.site} orders · ${o.bulk} bulk${o.manual ? ` · ${o.manual} manual` : ""} · ${o.accounts} accounts`;
  return refundCents > 0 ? `${base} · after ${formatMoney(refundCents)} refunded` : base;
}

/** Under a contribution stat: what it is made of, and the gross margin of newer orders. */
function contributionHint(p: { basis: string; fresh: { orders: number; grossMarginCents: number } }): string {
  return p.fresh.orders > 0 ? `${p.basis} · newer orders gross margin ${formatMoney(p.fresh.grossMarginCents)}` : p.basis;
}

/** Start of the rolling last 24 hours that the count-up replays. */
function last24hStart(): Date {
  return new Date(Date.now() - 24 * 60 * 60 * 1000);
}

/** True when the metrics window runs up to now, so recent sales are in it. */
function coversToday(range: MetricsRange): boolean {
  return !range.to || range.to.getTime() > Date.now();
}

export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The layout shows the sign-in form to non-admins; never load data for them.
  if ((await auth())?.user?.role !== "admin") return null;

  const params = await searchParams;
  const range = parseMetricsRange(params);
  const label = rangeLabel(range);
  // Remount the money stats when the owner picks another window, so they
  // replay today's gain rather than "counting up" between ranges.
  const rangeKey = ["range", "from", "to"].map((k) => String(params[k] ?? "")).join("|");
  // The count-up shows what came in over the last 24 hours (rolling, like the
  // Today filter), so it plays at any hour, not only after a New York midnight.
  const todayStart = last24hStart();

  // Orders logged before the cutoff keep their legacy figures, added up as
  // before. Newer orders go through the shared calculation that the order
  // pages and Supplier finance use, so the numbers match everywhere.
  const createdBefore = NEW_ORDERS_FROM;
  const [
    legacyAll,
    legacyPeriod,
    legacyToday,
    fresh,
    bulkEntries,
    manualEntries,
    replEntries,
    rails,
    sources,
    customers,
    comms,
  ] = await Promise.all([
    legacyTotals({ createdBefore }),
    legacyTotals({ from: range.from, to: range.to, createdBefore }),
    legacyTotals({ from: todayStart, createdBefore }),
    newOrders(db),
    recentBulkSales(20),
    recentManualOrders(20),
    recentReplacements(20),
    railMix(),
    sourceMix(),
    topCustomers(8),
    commissionSummary(),
  ]);
  const all = overviewProfit(legacyAll, sumProfit(fresh));
  const period = overviewProfit(legacyPeriod, sumProfit(fresh, { from: range.from, to: range.to }));
  const today = overviewProfit(legacyToday, sumProfit(fresh, { from: todayStart }));
  const freshById = new Map(fresh.map((o) => [o.id, o]));

  const [replaceable, stockRows, suspectedDupes, linkForm, linkRows] = await Promise.all([
    replaceableAccounts(db),
    availableStockOptions(db),
    suspectedDuplicateReplacements(db),
    wholesaleFormData(),
    wholesaleSummaries(db, { bulkSaleIds: bulkEntries.map((b) => b.id) }),
  ]);
  // Bulk orders made from a payment link, by bulk order id.
  const linkBy = new Map(linkRows.map((l) => [l.bulkSaleId, l]));
  const replaceOptions = [
    ...replaceable.site.map((d) => ({
      id: `d:${d.id}`,
      label: `${d.orderCode} · delivered ${d.deliveredAt ? formatDate(d.deliveredAt) : ""}`,
    })),
    ...replaceable.other.map((sl) => ({
      id: `s:${sl.id}`,
      label: `${sl.kind === "bulk" ? `Bulk, ${sl.coach ?? ""}` : `Manual, ${sl.customer ?? ""}`} · account ${sl.position}${
        sl.recipient ? ` (${sl.recipient})` : ""
      } · delivered ${sl.deliveredAt ? formatDate(sl.deliveredAt) : ""}`,
    })),
  ];
  const stockOptions = stockOptionLabels(stockRows);

  const totalRailRevenue = rails.reduce((s, r) => s + Number(r.revenueCents), 0);

  // What came in over the last 24 hours. The money stats count up by this
  // much when the Overview opens. The range tiles only replay it when their
  // window runs up to now (a shorter window counts up from zero).
  const todayRevenue = today.revenueCents;
  const todayProfit = today.contributionCents;
  const rangeCoversToday = coversToday(range);
  const { alerts: lowStockAlerts } = await lowStock(db);
  const periodTodayRevenue = rangeCoversToday ? todayRevenue : 0;
  const periodTodayProfit = rangeCoversToday ? todayProfit : 0;

  return (
    <div className="space-y-8">
      <DashboardLive />
      <PageHeader marker="overview" title="Overview" description={<>Revenue, profit, and where the volume comes from.</>} />
      <LowStockBanner alerts={lowStockAlerts} />

      <div className="space-y-3">
        <MetricsRangePicker
          preset={range.preset}
          fromDay={range.fromDay}
          toDay={range.toDay}
        />
        <p className="text-center font-mono text-xs text-muted-foreground">{describeRange(range)}</p>
      </div>

      <div key={rangeKey} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={`Revenue (${label})`}
          value={<LiveMoney cents={period.revenueCents} todayCents={periodTodayRevenue} />}
          hint={countsHint(period.orders, period.fresh.refundCents)}
        />
        <Stat
          label={`Contribution (${label})`}
          accent="success"
          value={<LiveMoney cents={period.contributionCents} todayCents={periodTodayProfit} />}
          hint={contributionHint(period)}
        />
        <Stat
          label="Revenue (all time)"
          accent="violet"
          value={<LiveMoney cents={all.revenueCents} todayCents={todayRevenue} />}
          hint={countsHint(all.orders, all.fresh.refundCents)}
        />
        <Stat
          label="Contribution (all time)"
          accent="cyan"
          value={<LiveMoney cents={all.contributionCents} todayCents={todayProfit} />}
          hint={contributionHint(all)}
        />
      </div>

      <OverviewProfitCard periodLabel={label} period={period} all={all} cutoff={NEW_ORDERS_FROM} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Manual orders
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              (sold outside the site, entered by hand)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <ManualOrderForm />

          {manualEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No manual orders logged yet. Add one above and it will count
              toward the revenue numbers at the top.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {manualEntries.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(o.soldAt)}
                    </TableCell>
                    <TableCell>
                      <span className="font-medium">{o.customerName}</span>
                      {o.notes && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {o.notes}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatMoney(o.amountCents)}
                    </TableCell>
                    <TableCell className="text-right">
                      <OrderProfitCell order={freshById.get(o.id)} typedProfitCents={o.profitCents} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Link href={`/admin/allocations/manual/${o.id}`} className="mr-2 text-xs underline">
                        Accounts
                      </Link>
                      <EditManualOrderButton
                        entry={{
                          id: o.id,
                          customerName: o.customerName,
                          soldOn: o.soldAt.toISOString().slice(0, 10),
                          amountCents: o.amountCents,
                          profitCents: o.profitCents,
                          notes: o.notes,
                        }}
                      />
                      <ActionButton
                        action={deleteManualOrder.bind(null, o.id)}
                        variant="ghost"
                        confirmText={`Remove the order for ${o.customerName}? The amount will come off the totals.`}
                        successText="Order removed"
                      >
                        Remove
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Bulk orders to coaches
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              (entered by hand, or made from a payment link)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <BulkSaleForm />

          <div className="space-y-3 rounded-md border border-border/60 p-4">
            <div>
              <p className="text-sm font-medium">Create payment link</p>
              <p className="text-xs text-muted-foreground">
                For an approved partner at a negotiated price. This makes the bulk order straight away as unpaid, with its account slots. It counts toward revenue and profit only once the card payment is confirmed. Do not also add it by hand above.
              </p>
            </div>
            <WholesaleLinkForm {...linkForm} />
          </div>

          {bulkEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No bulk orders logged yet. Add one above and it will count toward
              the revenue and profit numbers at the top.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Coach</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {bulkEntries.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(b.soldAt)}
                    </TableCell>
                    <TableCell>
                      <span className="font-medium">{b.coachName}</span>
                      {linkBy.get(b.id) && (
                        <span
                          className={`ml-2 rounded border px-1.5 py-0.5 text-xs ${
                            linkBy.get(b.id)!.status === "paid" && !linkBy.get(b.id)!.reviewOpen
                              ? "border-brand-success/50 text-brand-success"
                              : "border-brand-warning/60 text-brand-warning"
                          }`}
                        >
                          {STATUS_LABEL[linkBy.get(b.id)!.status]}
                          {linkBy.get(b.id)!.status === "paid" && linkBy.get(b.id)!.reviewOpen ? ", needs a look" : ""}
                        </span>
                      )}
                      {b.notes && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {b.notes}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{b.accounts}</TableCell>
                    <TableCell className="text-right">
                      {formatMoney(b.revenueCents)}
                    </TableCell>
                    <TableCell className="text-right">
                      {linkBy.get(b.id) && linkBy.get(b.id)!.status !== "paid" ? (
                        <span className="text-xs text-muted-foreground">Not counted</span>
                      ) : (
                        <OrderProfitCell order={freshById.get(b.id)} typedProfitCents={b.profitCents} />
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Link href={`/admin/allocations/bulk/${b.id}`} className="mr-2 text-xs underline">
                        {linkBy.get(b.id) ? "Payment and accounts" : "Accounts"}
                      </Link>
                      {linkBy.get(b.id) ? (
                        linkBy.get(b.id)!.status === "unpaid" && (
                          <CopyLinkButton url={`${env.APP_URL}${payPath(linkBy.get(b.id)!.token)}`} variant="ghost" />
                        )
                      ) : (
                      <>
                      <EditBulkSaleButton
                        entry={{
                          id: b.id,
                          coachName: b.coachName,
                          accounts: b.accounts,
                          soldOn: b.soldAt.toISOString().slice(0, 10),
                          revenueCents: b.revenueCents,
                          profitCents: b.profitCents,
                          notes: b.notes,
                        }}
                      />
                      <ActionButton
                        action={deleteBulkSale.bind(null, b.id)}
                        variant="ghost"
                        confirmText={`Remove the bulk order for ${b.coachName}? The revenue and profit will come off the totals.`}
                        successText="Bulk order removed"
                      >
                        Remove
                      </ActionButton>
                      </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Replacements
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              (the replacement account&apos;s actual cost, taken off profit once)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <OverviewReplacementForm accounts={replaceOptions} options={stockOptions} />
          <p className="text-center text-xs text-muted-foreground">
            A Replace on a claim or on an order counts here too, once, at the actual cost. Older entries keep the cost they were saved with.
          </p>

          {suspectedDupes.length > 0 && (
            <div className="space-y-3 rounded-md border border-brand-warning/50 p-4 text-center">
              <p className="text-sm font-medium text-brand-warning">
                Check these: an older replacement entry and a claim replacement on the same days may be the same event
              </p>
              <ul className="space-y-3 text-sm">
                {suspectedDupes.map((d) => (
                  <li key={`${d.replacementId}-${d.claimId}`} className="space-y-1">
                    <p>
                      Entry {formatDate(d.replacedAt)}, {d.accounts} account{d.accounts === 1 ? "" : "s"}, {formatMoney(d.costCents)}
                      {" "}and claim on{" "}
                      <Link href={`/admin/orders/${d.orderCode}`} className="underline">
                        {d.orderCode}
                      </Link>{" "}
                      replaced {d.claimResolvedAt ? formatDate(d.claimResolvedAt) : ""}
                      {d.claimReplacementCostCents != null ? ` (that account cost ${formatMoney(d.claimReplacementCostCents)} in site cost)` : ""}.
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Nothing has been changed. If it is a double count, remove the entry below.
                    </p>
                    <ActionButton
                      action={markDuplicateReviewedAction.bind(null, d.replacementId)}
                      variant="outline"
                      successText="Marked reviewed"
                    >
                      Reviewed, keep both
                    </ActionButton>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {replEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No replacements logged yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {replEntries.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(r.replacedAt)}
                    </TableCell>
                    <TableCell className="text-right">{r.accounts}</TableCell>
                    <TableCell className="text-right font-medium text-brand-gold">
                      {formatMoney(r.costCents)}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {r.notes}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.slotId ? (
                        <span className="whitespace-nowrap text-xs text-muted-foreground">From inventory</span>
                      ) : (
                      <ActionButton
                        action={deleteReplacement.bind(null, r.id)}
                        variant="ghost"
                        confirmText={`Remove this replacement of ${r.accounts} account${r.accounts === 1 ? "" : "s"}? The cost will come back onto profit.`}
                        successText="Replacement removed"
                      >
                        Remove
                      </ActionButton>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Payment rail mix
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                (watch processor concentration)
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {rails.length === 0 && (
              <p className="text-sm text-muted-foreground">No paid orders yet.</p>
            )}
            {rails.map((r) => {
              const pct = totalRailRevenue
                ? Math.round((Number(r.revenueCents) / totalRailRevenue) * 100)
                : 0;
              return (
                <div key={r.method}>
                  <div className="flex justify-between text-sm">
                    <span>{paymentMethodLabel(r.method)}</span>
                    <span>
                      {formatMoney(Number(r.revenueCents))} · {pct}%
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-border">
                    <div
                      className="h-1.5 rounded-full bg-brand-gold"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Volume by source</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Source</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sources.map((s) => (
                  <TableRow key={s.source}>
                    <TableCell className="capitalize">{s.source}</TableCell>
                    <TableCell className="text-right">
                      {Number(s.accountsSold)}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatMoney(Number(s.revenueCents))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-4 text-xs text-muted-foreground">
              Referral commissions, accrued:{" "}
              <strong>{formatMoney(comms.accruedCents)}</strong> · paid out:{" "}
              {formatMoney(comms.paidCents)}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Top customers by lifetime value</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
                <TableHead className="text-right">LTV</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map((c) => (
                <TableRow key={c.userId}>
                  <TableCell>
                    <span className="font-medium">{c.name ?? c.email}</span>
                    {c.name && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {c.email}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="capitalize">{c.role}</TableCell>
                  <TableCell className="text-right">{Number(c.orderCount)}</TableCell>
                  <TableCell className="text-right">
                    {Number(c.accountsBought)}
                  </TableCell>
                  <TableCell className="text-right font-medium text-brand-gold">
                    {formatMoney(Number(c.ltvCents))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
