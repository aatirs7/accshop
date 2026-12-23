import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { UnitRow } from "@/components/portal/workspace-tables";
import { formatDate } from "@/lib/format";

const SHOWN = 6;

/** The next thing to do, above the table: received units nobody has yet, and ones that came back. `linkBase` is null in the owner's preview. */
export function ReadyToDistribute({ units, linkBase = "/partner-portal/units" }: { units: UnitRow[]; linkBase?: string | null }) {
  const ready = units.filter((u) => u.status === "received" && !u.distributedAt && !["selected", "notifying", "notified"].includes(u.delivery?.state ?? ""));
  if (!ready.length) return null;
  return (
    <section aria-label="Ready to distribute" className="mb-6 space-y-3">
      <h2 className="text-center font-display text-xl font-medium">Ready to distribute</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ready.slice(0, SHOWN).map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-4 text-sm">
            <span className="min-w-0">
              <span className="block font-medium">
                Unit {u.position}
                {u.replacementFor !== null && ", replacement"}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                <span className="font-mono">{u.orderRef}</span>
                {u.receivedAt && `, received ${formatDate(new Date(u.receivedAt))}`}
              </span>
              {u.delivery && <span className="block text-xs text-brand-warning">{u.delivery.state === "failed" ? "Message not sent" : u.delivery.state === "expired" ? "Not opened in time" : "Stopped"}</span>}
            </span>
            {linkBase ? (
              <Button asChild className="h-11 px-4">
                <Link href={`${linkBase}/${u.id}/distribute`} prefetch={false}>
                  Distribute
                </Link>
              </Button>
            ) : (
              <Button className="h-11 px-4" disabled>
                Distribute
              </Button>
            )}
          </li>
        ))}
      </ul>
      {ready.length > SHOWN && <p className="text-center text-xs text-muted-foreground">{ready.length - SHOWN} more in the list below, under Received.</p>}
    </section>
  );
}
