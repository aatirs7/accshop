import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

type Summary = { paidOrders: number; paidUnits: number; paidCents: number; received: number; waiting: number; distributed: number; notified?: number };

const n = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

function Metric({ label, value, note, lead, tone, share, className }: { label: string; value: string; note: string; lead?: boolean; tone?: string; share?: number; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col items-center rounded-xl border border-border/60 bg-card p-4 text-center", lead && "bg-brand-raised/60 sm:p-6", className)}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 w-full">
        <p className={cn("font-display font-medium tabular-nums [overflow-wrap:anywhere]", lead ? "text-2xl min-[400px]:text-3xl sm:text-4xl" : "text-2xl sm:text-3xl", tone)}>{value}</p>
        {share !== undefined && (
          <div aria-hidden className="mx-auto mt-3 h-1 w-full max-w-32 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full bg-current", tone)} style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }} />
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">{note}</p>
      </dd>
    </div>
  );
}

/** The partner's totals, from `portalWorkspace` as they are. Used by the portal and by the owner's preview, so both show the same. */
export function WorkspaceSummary({ summary: s }: { summary: Summary }) {
  const of = (part: number) => (s.paidUnits > 0 ? part / s.paidUnits : 0);
  return (
    <dl aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-6">
      <Metric lead className="sm:col-span-3" label="Total paid" value={formatMoney(s.paidCents)} tone="text-brand-gold" note={`on ${n(s.paidOrders, "paid order")}`} />
      <Metric lead className="sm:col-span-3" label="Paid accounts" value={String(s.paidUnits)} note={s.paidUnits ? "on your paid orders" : "none paid yet"} />
      <Metric className="sm:col-span-2" label="Received" value={String(s.received)} tone={s.received ? "text-brand-success" : undefined} share={of(s.received)} note={`of ${n(s.paidUnits, "paid account")}`} />
      <Metric className="sm:col-span-2" label="Awaiting handover" value={String(s.waiting)} tone={s.waiting ? "text-brand-warning" : undefined} share={of(s.waiting)} note={s.waiting ? "paid, not handed over yet" : "nothing waiting"} />
      <Metric className="col-span-2" label="Distributed" value={String(s.distributed)} share={of(s.distributed)} note={s.notified ? `${n(s.notified, "more student")} notified, not opened yet` : "passed on by your team"} />
    </dl>
  );
}
