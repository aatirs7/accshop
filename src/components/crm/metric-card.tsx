import { cn } from "@/lib/utils";

/** The CRM's stat card: centred mono label, big number, small mono note. */
export function MetricCard({
  label,
  value,
  sub,
  tone,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  /** Optional colour for the number (e.g. a warning). */
  tone?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "group relative flex flex-col items-center overflow-hidden rounded-xl border bg-card p-4 text-center ring-1 ring-foreground/[0.04] transition-colors hover:border-foreground/15",
        className,
      )}
    >
      <span className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">{label}</span>
      <div className={cn("mt-3 font-display text-[1.7rem] font-semibold leading-none tabular-nums", tone)}>{value}</div>
      {sub != null && <div className="mt-2 font-mono text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}
