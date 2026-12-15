import { cn } from "@/lib/utils";

export type MetricAccent = "primary" | "success" | "violet" | "cyan" | "warning";

/** The CRM's stat card: centred mono label, big glowing number, small mono note. */
export function MetricCard({
  label,
  value,
  sub,
  tone,
  accent,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  /** Optional colour for the number (e.g. a warning). */
  tone?: string;
  /** Colour of the tile's glow and hairline. A warning tone turns it amber. */
  accent?: MetricAccent;
  className?: string;
}) {
  const a = accent ?? (tone?.includes("brand-warning") ? "warning" : tone?.includes("brand-success") ? "success" : "primary");
  return (
    <div
      data-accent={a}
      className={cn(
        "crm-metric group relative flex flex-col items-center overflow-hidden rounded-xl border bg-card p-4 text-center",
        className,
      )}
    >
      <span className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">{label}</span>
      <div
        data-tone={tone ? "" : undefined}
        className={cn("crm-metric-value mt-3 font-display text-[1.7rem] font-semibold leading-none tabular-nums", tone)}
      >
        {value}
      </div>
      {sub != null && <div className="mt-2 font-mono text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}
