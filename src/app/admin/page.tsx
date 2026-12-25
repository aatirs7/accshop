import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { formatDate, formatMoney } from "@/lib/format";
import { env } from "@/lib/env";
import { isOwner } from "@/lib/connector/store";
import { expected, readDemand, shortBy } from "@/lib/feeds/asid-demand";
import { parseMetricsRange, rangeLabel, rangeQuery, rangeSpan } from "@/lib/admin/metrics-range";
import { basisNote, dashboardData, overviewMoney, type QueueItem } from "@/lib/admin/dashboard";
import { NEW_ORDERS_FROM } from "@/lib/finance/reports";
import { MetricsRangePicker } from "@/components/admin/metrics-range-picker";
import { MetricCard } from "@/components/crm/metric-card";
import { LiveMoney } from "@/components/crm/live-money";
import { DashboardLive } from "@/components/crm/dashboard-live";
import { OverviewProfitCard } from "@/components/admin/profit-breakdown";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const SECTIONS: { key: QueueItem["section"]; title: string }[] = [
  { key: "money", title: "Money" },
  { key: "fulfil", title: "Accounts to deliver" },
  { key: "stock", title: "Stock and suppliers" },
  { key: "decide", title: "Needs a decision" },
];

/** True when the period runs up to now, so the last day's sales are in it. */
function coversNow(to: Date | undefined, now: Date): boolean {
  return !to || to.getTime() > now.getTime();
}

/**
 * The owner's home: money for the period (Today by default, from midnight
 * New York time), where the business stands, and the exceptions that need a
 * decision. Every figure comes from the same functions the other screens
 * use; nothing is recalculated here.
 */
export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The layout shows the sign-in form to non-admins; never load data for them.
  const me = (await auth())?.user;
  if (me?.role !== "admin") return null;

  const now = new Date();
  const params = await searchParams;
  const range = parseMetricsRange(params, now);
  const label = rangeLabel(range);
  const span = rangeSpan(range);
  // The count-up replays what came in over the last 24 hours, so it plays at any hour.
  const last24h = { from: new Date(now.getTime() - 24 * 3_600_000) };
  const [[period, all, recent], dash] = await Promise.all([
    overviewMoney(db, [{ from: range.from, to: range.to }, {}, last24h]),
    dashboardData(db, now),
  ]);
  const covers = coversNow(range.to, now);
  const isAll = range.preset === "all";
  const periodBasis = basisNote(period);
  const allBasis = basisNote(all);
  const p = dash.position;
  const rangeKey = rangeQuery(range);

  return (
    <div className="space-y-8">
      <DashboardLive />
      <header className="flex flex-col items-center gap-3 text-center">
        <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">{"//"} overview</div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Overview</h1>
        <MetricsRangePicker preset={range.preset} fromDay={range.fromDay} toDay={range.toDay} />
        {range.preset === "today" && <p className="font-mono text-[11px] text-muted-foreground">Since midnight, New York time</p>}
        {span && <p className="font-mono text-[11px] text-muted-foreground">{span}</p>}
      </header>

      <section key={rangeKey} aria-label="Money" className={cn("grid grid-cols-2 gap-3 sm:gap-4", !isAll && "lg:grid-cols-4")}>
        <MetricCard
          label={`Paid revenue, ${label}`}
          value={<LiveMoney cents={period.revenueCents} todayCents={covers ? recent.revenueCents : 0} />}
          sub={`${period.orders.site + period.orders.bulk + period.orders.manual} sales · ${period.orders.accounts} accounts`}
        />
        <MetricCard
          label={`Profit, ${label}`}
          accent="success"
          value={<LiveMoney cents={period.contributionCents} todayCents={covers ? recent.contributionCents : 0} />}
          sub={<ProfitNote basis={periodBasis} />}
        />
        {!isAll && (
          <>
            <MetricCard
              label="Paid revenue, all time"
              accent="violet"
              value={<LiveMoney cents={all.revenueCents} todayCents={recent.revenueCents} />}
              sub={`${all.orders.site + all.orders.bulk + all.orders.manual} sales · ${all.orders.accounts} accounts`}
            />
            <MetricCard
              label="Profit, all time"
              accent="cyan"
              value={<LiveMoney cents={all.contributionCents} todayCents={recent.contributionCents} />}
              sub={<ProfitNote basis={allBasis} />}
            />
          </>
        )}
      </section>
      <p className="-mt-4 text-center font-mono text-[11px] text-muted-foreground">
        Profit is before card fees and overhead. Unpaid links are never counted.
      </p>

      <section aria-label="Where things stand" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Position href="/admin/inventory?status=approved" label="Ready stock" value={String(p.readyStock)} sub={p.stillToDeliver > p.readyStock ? `${p.stillToDeliver - p.readyStock} short of what is owed` : "approved, not assigned"} warn={p.stillToDeliver > p.readyStock} />
        <Position href="/admin/orders?status=outstanding" label="Set aside" value={String(p.heldForOrders)} sub="on an order, not handed over" />
        <Position href="/admin/orders?status=outstanding" label="Still to deliver" value={String(p.stillToDeliver)} sub={`accounts on ${p.stillToDeliverOrders} paid orders`} warn={p.stillToDeliver > 0} />
        <Position href="/admin/orders?type=link&status=unpaid" label="Unpaid links" value={String(p.unpaidLinks)} sub={formatMoney(p.unpaidLinksCents)} />
        <Position href="/admin/purchasing/finance" label="You owe suppliers" value={formatMoney(p.supplierPayableCents)} sub={`they owe you ${p.supplierUnitsOwed} ${p.supplierUnitsOwed === 1 ? "account" : "accounts"}${p.supplierAdvanceCents > 0 ? `, ${formatMoney(p.supplierAdvanceCents)} paid ahead` : ""}`} />
        <Position href="/admin/inventory?status=pending" label="Waiting for check" value={String(p.pendingCheck)} sub={p.olderUnchecked ? `${p.olderUnchecked} older, not checked` : "new stock"} warn={p.pendingCheck > 0} />
      </section>

      {/* The owner's own planning in ASID, not for every admin. */}
      {isOwner({ role: me.role, email: me.email ?? "" }) && (
        <Suspense fallback={null}>
          <Expected position={p} />
        </Suspense>
      )}

      <section aria-label="Needs you" className="mx-auto max-w-4xl space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="font-display text-lg font-semibold">Needs you</h2>
          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{dash.queue.length ? `${dash.queue.length} items` : ""}</span>
        </div>
        {dash.queue.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-8 text-center">
            <CheckCircle2 className="size-6 text-brand-success" aria-hidden />
            <p className="text-sm font-medium">All clear</p>
            <p className="text-xs text-muted-foreground">No payments, deliveries, stock checks or tickets waiting on you.</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            {SECTIONS.map((s) => {
              const items = dash.queue.filter((q) => q.section === s.key);
              if (!items.length) return null;
              return (
                <div key={s.key} className="border-b border-border/50 last:border-0">
                  <p className="bg-muted/30 px-4 py-1.5 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">{s.title}</p>
                  {items.map((q) => (
                    <QueueRow key={q.key} item={q} />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <details className="group mx-auto max-w-5xl">
        <summary className="mx-auto flex w-fit cursor-pointer list-none items-center gap-2 rounded-full border border-border/60 px-4 py-1.5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground">
          Financial details
          <ArrowRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
        </summary>
        <div className="mt-4 space-y-3">
          <OverviewProfitCard periodLabel={label} period={period} all={all} cutoff={NEW_ORDERS_FROM} />
          <p className="text-center text-sm">
            <Link href={`/admin/finances?${rangeKey}`} className="underline underline-offset-4">
              Open Finances
            </Link>{" "}
            <span className="text-muted-foreground">for how customers paid, sales by channel and top customers.</span>
          </p>
        </div>
      </details>
    </div>
  );
}

/** Forecasts from ASID. They sit apart from sales and never make an order. */
async function Expected({ position }: { position: Parameters<typeof shortBy>[0] }) {
  const d = await readDemand(env.ASID_FEED_SECRET);
  const day = (iso: string) => formatDate(new Date(`${iso}T12:00:00Z`));
  const e = d && expected(d);
  const old = e?.lines.reduce((t, l) => t + l.oldLines, 0) ?? 0;
  const short = e?.units ? shortBy(position, e.units) : 0;
  return (
    <section aria-label="Expected demand" className="mx-auto max-w-4xl rounded-xl border bg-card/70 px-4 py-3 text-center text-sm">
      <h2 className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">Expected, from ASID</h2>
      {!e ? (
        <p className="mt-1 text-muted-foreground">ASID did not answer. Your orders and stock here are not affected.</p>
      ) : !e.lines.length ? (
        <p className="mt-1 text-muted-foreground">No demand is planned in ASID.</p>
      ) : (
        <>
          <ul className="mt-1 flex flex-wrap justify-center gap-x-5 gap-y-1">
            {e.lines.map((l) => (
              <li key={l.kind}>
                {l.label}: <span className="font-semibold tabular-nums">{l.units ?? "number not known"}</span>
                {l.needBy && <span className="text-muted-foreground">, needed by {day(l.needBy)}</span>}
                {l.asOf && <span className="text-muted-foreground">, as of {day(l.asOf)}</span>}
              </li>
            ))}
          </ul>
          <p className={cn("mt-1", short > 0 ? "text-brand-warning" : "text-muted-foreground")}>
            {e.units === null ? "No number is known yet." : short > 0 ? `If all of it is ordered, you are ${short} short after ready and incoming accounts.` : "Ready and incoming accounts would cover it."}
            {e.units !== null && e.unknown > 0 && ` ${e.unknown} more without a number.`}
          </p>
          {old > 0 && <p className="text-xs text-brand-warning">{old === 1 ? "One entry is old." : `${old} entries are old.`} Check in ASID, under Demand.</p>}
        </>
      )}
      <p className="mt-1 text-xs text-muted-foreground">Forecasts only. Not sales, and nothing is ordered from them.</p>
    </section>
  );
}

function ProfitNote({ basis }: { basis: { short: string; long: string; exact: boolean } }) {
  return (
    <span title={basis.long} className={cn(!basis.exact && "text-brand-warning/90")}>
      {!basis.exact && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-brand-warning align-middle" aria-hidden />}
      {basis.short}
    </span>
  );
}

function Position({ href, label, value, sub, warn, className }: { href: string; label: string; value: string; sub: string; warn?: boolean; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "group rounded-xl border bg-card/70 px-4 py-3 text-center transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        warn && "border-brand-warning/40",
        className,
      )}
    >
      <span className="block font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">{label}</span>
      <span className={cn("mt-1.5 block font-display text-xl font-semibold tabular-nums", warn && "text-brand-warning")}>{value}</span>
      <span className="mt-0.5 block text-[11px] text-muted-foreground">{sub}</span>
    </Link>
  );
}

const TONE: Record<QueueItem["tone"], string> = {
  danger: "bg-destructive",
  warning: "bg-brand-warning",
  info: "bg-primary/70",
};

function QueueRow({ item }: { item: QueueItem }) {
  return (
    <Link href={item.href} className="flex items-center gap-3 border-t border-border/40 px-4 py-3 text-sm transition-colors first:border-0 hover:bg-muted/40">
      <span className={cn("size-2 shrink-0 rounded-full", TONE[item.tone])} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{item.title}</span>
        {item.detail && <span className="block truncate text-xs text-muted-foreground sm:ml-2 sm:inline">{item.detail}</span>}
      </span>
      <span className={cn("shrink-0 rounded-full px-2 py-0.5 font-mono text-xs tabular-nums", item.tone === "danger" ? "bg-destructive/15 text-destructive" : item.tone === "warning" ? "bg-brand-warning/15 text-brand-warning" : "bg-primary/15 text-primary")}>
        {item.count}
      </span>
      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}
