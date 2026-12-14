import { auth } from "@/lib/auth";
import {
  bulkSalesSummary,
  commissionSummary,
  manualOrdersSummary,
  railMix,
  recentBulkSales,
  recentManualOrders,
  recentReplacements,
  replacementsSummary,
  revenueSummary,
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
import { ReplacementForm } from "@/components/admin/replacement-form";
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
import { MetricCard } from "@/components/crm/metric-card";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <MetricCard label={label} value={value} sub={hint} />;
}

/**
 * Prefer the YYYY-MM-DD the owner picked over the timestamp: the timestamp
 * is their local midnight, which the server (UTC) could format as the
 * previous day.
 */
function formatDay(day: string | undefined, fallback: Date | undefined): string {
  if (day) {
    const [y, m, d] = day.split("-").map(Number);
    return formatDate(new Date(y, m - 1, d));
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

/**
 * "$1,200 site · $800 bulk · $300 manual" style breakdown under a combined
 * stat. Hand-entered orders are only listed once there are some.
 */
function splitHint(siteCents: number, bulkCents: number, manualCents: number): string {
  const base = `${formatMoney(siteCents)} site · ${formatMoney(bulkCents)} bulk`;
  return manualCents !== 0 ? `${base} · ${formatMoney(manualCents)} manual` : base;
}

/** Profit breakdown, showing the replacement cost taken off when there is any. */
function profitHint(
  siteCents: number,
  bulkCents: number,
  manualCents: number,
  replCents: number,
): string {
  const base = splitHint(siteCents, bulkCents, manualCents);
  return replCents > 0 ? `${base} · −${formatMoney(replCents)} repl` : base;
}

export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The layout shows the sign-in form to non-admins; never load data for them.
  if ((await auth())?.user?.role !== "admin") return null;

  const range = parseMetricsRange(await searchParams);
  const label = rangeLabel(range);

  const [
    allTime,
    period,
    bulkAllTime,
    bulkPeriod,
    bulkEntries,
    manualAllTime,
    manualPeriod,
    manualEntries,
    replAllTime,
    replPeriod,
    replEntries,
    rails,
    sources,
    customers,
    comms,
  ] = await Promise.all([
    revenueSummary(),
    revenueSummary({ from: range.from, to: range.to }),
    bulkSalesSummary(),
    bulkSalesSummary({ from: range.from, to: range.to }),
    recentBulkSales(20),
    manualOrdersSummary(),
    manualOrdersSummary({ from: range.from, to: range.to }),
    recentManualOrders(20),
    replacementsSummary(),
    replacementsSummary({ from: range.from, to: range.to }),
    recentReplacements(20),
    railMix(),
    sourceMix(),
    topCustomers(8),
    commissionSummary(),
  ]);

  const totalRailRevenue = rails.reduce((s, r) => s + Number(r.revenueCents), 0);

  // Headline numbers combine site checkout with hand-entered bulk and single
  // orders, then take off the cost of any accounts that had to be replaced.
  const periodRevenue =
    period.revenueCents + bulkPeriod.revenueCents + manualPeriod.amountCents;
  const periodProfit =
    period.marginCents +
    bulkPeriod.profitCents +
    manualPeriod.profitCents -
    replPeriod.costCents;
  const allRevenue =
    allTime.revenueCents + bulkAllTime.revenueCents + manualAllTime.amountCents;
  const allProfit =
    allTime.marginCents +
    bulkAllTime.profitCents +
    manualAllTime.profitCents -
    replAllTime.costCents;

  return (
    <div className="space-y-8">
      <PageHeader marker="overview" title="Overview" description={<>Revenue, profit, and where the volume comes from.</>} />

      <div className="space-y-3">
        <MetricsRangePicker
          preset={range.preset}
          fromDay={range.fromDay}
          toDay={range.toDay}
        />
        <p className="text-center font-mono text-xs text-muted-foreground">{describeRange(range)}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={`Revenue (${label})`}
          value={formatMoney(periodRevenue)}
          hint={`${period.orderCount} orders · ${bulkPeriod.saleCount} bulk${
            manualPeriod.orderCount ? ` · ${manualPeriod.orderCount} manual` : ""
          } · ${period.accountsSold + bulkPeriod.accountsSold} accounts`}
        />
        <Stat
          label={`Profit (${label})`}
          value={formatMoney(periodProfit)}
          hint={profitHint(
            period.marginCents,
            bulkPeriod.profitCents,
            manualPeriod.profitCents,
            replPeriod.costCents,
          )}
        />
        <Stat
          label="Revenue (all time)"
          value={formatMoney(allRevenue)}
          hint={`${allTime.accountsSold + bulkAllTime.accountsSold} accounts sold · ${splitHint(
            allTime.revenueCents,
            bulkAllTime.revenueCents,
            manualAllTime.amountCents,
          )}`}
        />
        <Stat
          label="Profit (all time)"
          value={formatMoney(allProfit)}
          hint={profitHint(
            allTime.marginCents,
            bulkAllTime.profitCents,
            manualAllTime.profitCents,
            replAllTime.costCents,
          )}
        />
      </div>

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
                    <TableCell className="text-right font-medium text-brand-gold">
                      {o.profitCents ? formatMoney(o.profitCents) : "Not set"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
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
              (supplied outside the site, entered by hand)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <BulkSaleForm />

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
                    <TableCell className="text-right font-medium text-brand-gold">
                      {formatMoney(b.profitCents)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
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
              (banned accounts you had to replace, $180 each, taken off profit)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <ReplacementForm />

          {replEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No replacements logged. Add one above whenever you replace a banned
              account and its cost comes off the profit numbers at the top.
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
                      <ActionButton
                        action={deleteReplacement.bind(null, r.id)}
                        variant="ghost"
                        confirmText={`Remove this replacement of ${r.accounts} account${r.accounts === 1 ? "" : "s"}? The cost will come back onto profit.`}
                        successText="Replacement removed"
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
            {sources.length === 0 ? (
              <p className="text-sm text-muted-foreground">No paid orders yet.</p>
            ) : (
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
            )}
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
          {customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No paying customers yet. Test orders are not counted here.
            </p>
          ) : (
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
          )}
        </CardContent>
      </Card>
    </div>
  );
}
