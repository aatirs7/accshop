import Link from "next/link";
import { Search } from "lucide-react";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatDate, formatMoney } from "@/lib/format";
import { payPath } from "@/lib/wholesale/store";
import {
  GROUP_LABEL,
  TYPE_LABEL,
  allOrderRows,
  countRows,
  filterRows,
  parseOrderFilters,
  type OrderFilters,
  type OrderRow,
  type OrderType,
  type StatusGroup,
} from "@/lib/admin/orders-view";
import { CopyLinkButton } from "@/components/admin/wholesale";
import { PageHeader } from "@/components/crm/page-header";
import { OrdersTabs } from "@/components/crm/section-tabs";
import { cn } from "@/lib/utils";

/** Long lists show this many rows; anything that needs action (unpaid, review, still to deliver) is never cut. */
const PAGE = 150;

const GROUP_TONE: Record<StatusGroup, string> = {
  paid: "border-brand-success/50 text-brand-success",
  unpaid: "border-primary/50 text-primary",
  review: "border-brand-warning/60 text-brand-warning",
  closed: "border-border text-muted-foreground",
};

function href(f: OrderFilters, change: Partial<Record<"type" | "status" | "q", string | undefined>>) {
  const q = new URLSearchParams();
  const type = "type" in change ? change.type : f.type;
  const status = "status" in change ? change.status : f.group;
  const text = "q" in change ? change.q : f.q;
  if (type) q.set("type", type);
  if (status) q.set("status", status);
  if (text) q.set("q", text);
  const s = q.toString();
  return s ? `/admin/orders?${s}` : "/admin/orders";
}

/**
 * Every order in one list: site orders, payment links and hand entries.
 * Each row opens the order's own page, where every action lives.
 */
export async function AllOrders({ params }: { params: Record<string, string | string[] | undefined> }) {
  const f = parseOrderFilters(params);
  const all = await allOrderRows(db);
  // Counts for the status chips follow the type and search, not the status.
  const scope = filterRows(all, { type: f.type, q: f.q });
  const counts = countRows(scope);
  const typeCounts = countRows(filterRows(all, { group: f.group, q: f.q })).byType;
  const rows = filterRows(all, f);
  const urgent = f.group === "unpaid" || f.group === "review" || f.group === "outstanding";
  const shown = urgent ? rows : rows.slice(0, PAGE);

  const statusChips: { key: string | undefined; label: string; n: number }[] = [
    { key: undefined, label: "All", n: scope.length },
    { key: "unpaid", label: GROUP_LABEL.unpaid, n: counts.byGroup.unpaid },
    { key: "review", label: GROUP_LABEL.review, n: counts.byGroup.review },
    { key: "outstanding", label: "Still to deliver", n: counts.outstandingOrders },
    { key: "paid", label: GROUP_LABEL.paid, n: counts.byGroup.paid },
    { key: "closed", label: "Expired, cancelled, refunded", n: counts.byGroup.closed },
  ];
  const typeChips: { key: OrderType | undefined; label: string; n: number }[] = [
    { key: undefined, label: "Every type", n: Object.values(typeCounts).reduce((a, b) => a + b, 0) },
    ...(["site", "link", "bulk", "manual"] as OrderType[]).map((t) => ({ key: t, label: TYPE_LABEL[t], n: typeCounts[t] })),
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        marker="orders"
        title="Orders"
        action={
          <Link href="/admin/account-delivery" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            Account delivery emails: preview and switch
          </Link>
        }
      />
      <OrdersTabs />

      <div className="mx-auto max-w-5xl space-y-3">
        <form action="/admin/orders" className="mx-auto flex max-w-md items-center gap-2 rounded-full border border-border/70 bg-card/70 px-4 py-1.5 focus-within:border-primary/60">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {f.type && <input type="hidden" name="type" value={f.type} />}
          {f.group && <input type="hidden" name="status" value={f.group} />}
          <input
            name="q"
            defaultValue={f.q ?? ""}
            placeholder="Search name, partner or code"
            aria-label="Search orders"
            className="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
          />
          {f.q && (
            <Link href={href(f, { q: undefined })} className="text-xs text-muted-foreground hover:text-foreground">
              Clear
            </Link>
          )}
        </form>
        <Chips label="Status" items={statusChips.map((c) => ({ ...c, href: href(f, { status: c.key }), on: (f.group ?? undefined) === c.key }))} />
        <Chips label="Type" items={typeChips.map((c) => ({ ...c, href: href(f, { type: c.key }), on: (f.type ?? undefined) === c.key }))} />
        {(f.group === "unpaid" || (!f.group && counts.byGroup.unpaid > 0)) && (
          <p className="text-center font-mono text-[11px] text-muted-foreground">
            Unpaid links: {counts.byGroup.unpaid}, {formatMoney(counts.unpaidCents)}, not counted in revenue
          </p>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="mx-auto max-w-5xl rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">No orders match.</p>
      ) : (
        <div className="mx-auto max-w-5xl overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[6.5rem_minmax(0,1fr)_7.5rem_5rem_6.5rem_9.5rem_6rem] items-center gap-3 border-b border-border/60 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground md:grid">
            <span>Date</span>
            <span>Buyer</span>
            <span>Type</span>
            <span className="text-right">Accounts</span>
            <span className="text-right">Amount</span>
            <span>Status</span>
            <span className="text-right">To deliver</span>
          </div>
          {shown.map((r) => (
            <Row key={r.key} r={r} />
          ))}
        </div>
      )}
      {shown.length < rows.length && (
        <p className="text-center text-xs text-muted-foreground">
          Showing the newest {shown.length} of {rows.length}. Search or pick a status to narrow it down.
        </p>
      )}
      <p className="text-center text-xs text-muted-foreground">
        Older hand entries made before Dec 17 were not tracked per account, so they show no accounts to deliver.
      </p>
    </div>
  );
}

function Chips({ label, items }: { label: string; items: { key: string | undefined; label: string; n: number; href: string; on: boolean }[] }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap justify-center gap-1.5">
      {items.map((c) => (
        <Link
          key={c.label}
          href={c.href}
          aria-current={c.on ? "true" : undefined}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
            c.on ? "border-primary/60 bg-primary/15 text-foreground" : "border-border/60 text-muted-foreground hover:text-foreground",
          )}
        >
          {c.label}
          <span className="font-mono tabular-nums opacity-80">{c.n}</span>
        </Link>
      ))}
    </div>
  );
}

function Row({ r }: { r: OrderRow }) {
  const owed = r.outstanding;
  return (
    <div className="group relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-border/40 px-4 py-3 text-sm last:border-0 hover:bg-muted/30 md:grid-cols-[6.5rem_minmax(0,1fr)_7.5rem_5rem_6.5rem_9.5rem_6rem]">
      <span className="order-3 font-mono text-xs text-muted-foreground md:order-none">{formatDate(r.at)}</span>
      <span className="order-1 min-w-0 md:order-none">
        <Link href={r.href} className="font-medium after:absolute after:inset-0 hover:underline">
          {r.who}
        </Link>
        {r.ref && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{r.ref}</span>}
      </span>
      <span className="order-4 text-xs text-muted-foreground md:order-none">{TYPE_LABEL[r.type]}</span>
      <span className="hidden text-right tabular-nums md:block">{r.accounts ?? ""}</span>
      <span className="order-2 text-right font-medium tabular-nums md:order-none">{formatMoney(r.amountCents)}</span>
      <span className="order-5 md:order-none">
        <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[11px]", GROUP_TONE[r.group])}>{r.status}</span>
      </span>
      <span className="order-6 flex items-center justify-end gap-2 text-right md:order-none">
        {r.payToken ? (
          <span className="relative z-10">
            <CopyLinkButton url={`${env.APP_URL}${payPath(r.payToken)}`} variant="ghost" />
          </span>
        ) : owed == null ? (
          <span className="text-xs text-muted-foreground">not tracked</span>
        ) : owed > 0 ? (
          <span className="font-mono text-xs font-semibold text-brand-warning">{owed} left</span>
        ) : r.group === "paid" ? (
          <span className="font-mono text-xs text-brand-success">done</span>
        ) : null}
      </span>
    </div>
  );
}
