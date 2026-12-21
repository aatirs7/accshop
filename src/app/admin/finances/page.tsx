import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { commissionSummary, railMix, sourceMix, topCustomers } from "@/lib/db/queries/reporting";
import { formatMoney } from "@/lib/format";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import { parseMetricsRange, rangeLabel, rangeSpan } from "@/lib/admin/metrics-range";
import { basisNote, overviewMoney } from "@/lib/admin/dashboard";
import { NEW_ORDERS_FROM } from "@/lib/finance/reports";
import { MetricsRangePicker } from "@/components/admin/metrics-range-picker";
import { OverviewProfitCard } from "@/components/admin/profit-breakdown";
import { MetricCard } from "@/components/crm/metric-card";
import { PageHeader } from "@/components/crm/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finances" };

/**
 * Money reports that used to sit at the bottom of the Overview, with the
 * same period picker. Same figures, same functions; nothing recalculated.
 */
export default async function FinancesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const range = parseMetricsRange(await searchParams);
  const label = rangeLabel(range);
  const span = rangeSpan(range);
  const [[period, all], rails, sources, customers, comms] = await Promise.all([
    overviewMoney(db, [{ from: range.from, to: range.to }, {}]),
    railMix(),
    sourceMix(),
    topCustomers(8),
    commissionSummary(),
  ]);
  const totalRailRevenue = rails.reduce((s, r) => s + Number(r.revenueCents), 0);
  const b = basisNote(period);

  return (
    <div className="space-y-8">
      <PageHeader
        marker="finances"
        title="Finances"
        action={
          <>
            <Link href="/admin/purchasing/finance" className="rounded-full border border-border/60 px-3 py-1.5 text-sm hover:border-primary/60">Supplier finance</Link>
            <Link href="/admin/records" className="rounded-full border border-border/60 px-3 py-1.5 text-sm hover:border-primary/60">Manual records</Link>
          </>
        }
      />
      <MetricsRangePicker preset={range.preset} fromDay={range.fromDay} toDay={range.toDay} basePath="/admin/finances" />
      {span && <p className="text-center font-mono text-[11px] text-muted-foreground">{span}</p>}

      <div className="mx-auto grid max-w-3xl gap-4 sm:grid-cols-3">
        <MetricCard label={`Paid revenue, ${label}`} value={formatMoney(period.revenueCents)} sub={`${period.orders.accounts} accounts`} />
        <MetricCard label={`Profit, ${label}`} accent="success" value={formatMoney(period.contributionCents)} sub={b.short} />
        <MetricCard label="Refunds, newer orders" accent="violet" value={formatMoney(period.fresh.refundCents)} sub={label} />
      </div>

      <OverviewProfitCard periodLabel={label} period={period} all={all} cutoff={NEW_ORDERS_FROM} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">How customers paid <span className="ml-1 text-xs font-normal text-muted-foreground">site orders, all time</span></CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {rails.length === 0 && <p className="text-sm text-muted-foreground">No paid orders yet.</p>}
            {rails.map((r) => {
              const pct = totalRailRevenue ? Math.round((Number(r.revenueCents) / totalRailRevenue) * 100) : 0;
              return (
                <div key={r.method}>
                  <div className="flex justify-between text-sm">
                    <span>{paymentMethodLabel(r.method)}</span>
                    <span className="tabular-nums">
                      {formatMoney(Number(r.revenueCents))} · {pct}%
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-border">
                    <div className="h-1.5 rounded-full bg-brand-gold" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sales by channel <span className="ml-1 text-xs font-normal text-muted-foreground">site orders, all time</span></CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Channel</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sources.map((s) => (
                  <TableRow key={s.source}>
                    <TableCell className="capitalize">{s.source}</TableCell>
                    <TableCell className="text-right">{Number(s.accountsSold)}</TableCell>
                    <TableCell className="text-right">{formatMoney(Number(s.revenueCents))}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-4 text-xs text-muted-foreground">
              Referral commissions, accrued: <strong>{formatMoney(comms.accruedCents)}</strong> · paid out: {formatMoney(comms.paidCents)}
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
                <TableHead className="text-right">Lifetime value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map((c) => (
                <TableRow key={c.userId}>
                  <TableCell>
                    <Link href={`/admin/customers/${c.userId}`} className="font-medium hover:underline">
                      {c.name ?? c.email}
                    </Link>
                    {c.name && <span className="ml-2 text-xs text-muted-foreground">{c.email}</span>}
                  </TableCell>
                  <TableCell className="capitalize">{c.role}</TableCell>
                  <TableCell className="text-right">{Number(c.orderCount)}</TableCell>
                  <TableCell className="text-right">{Number(c.accountsBought)}</TableCell>
                  <TableCell className="text-right font-medium text-brand-gold">{formatMoney(Number(c.ltvCents))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
