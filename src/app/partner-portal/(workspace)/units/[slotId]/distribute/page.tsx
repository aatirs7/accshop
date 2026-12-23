import Link from "next/link";
import { notFound } from "next/navigation";
import { LivePicker, LiveStatus } from "@/components/delivery/distribute-unit";
import { SendHistory } from "@/components/delivery/send-status";
import { db } from "@/lib/db";
import { distributionOn, requireDelivery } from "@/lib/delivery/config";
import { canSend, sendsOf } from "@/lib/delivery/distributions";
import { LIVE_STATES } from "@/lib/delivery/state";
import { brandStyle } from "@/lib/portal/brand";
import { requirePortalMember } from "@/lib/portal/gate";
import { portalWorkspace } from "@/lib/portal/workspace";

export const metadata = { title: "Distribute a unit" };
export const maxDuration = 60;

/** One unit on its way to a student: pick the ticket, or see where the send stands. */
export default async function DistributeUnitPage({ params }: { params: Promise<{ slotId: string }> }) {
  await requireDelivery(() => distributionOn(db));
  const viewer = await requirePortalMember();
  const { slotId } = await params;
  const ws = await portalWorkspace(db, viewer);
  const unit = ws.units.find((u) => u.id === slotId);
  if (!unit) notFound();
  const sends = await sendsOf(db, { partnerId: viewer.partnerId, slotId });
  const [latest, ...earlier] = sends;
  const live = latest && (LIVE_STATES as readonly string[]).includes(latest.state);
  const pickable = !live && (await canSend(db, viewer, slotId));
  if (!latest && !pickable) notFound();
  const label = `Unit ${unit.position}${unit.replacementFor !== null ? ", replacement" : ""}`;
  return (
    <div className="mx-auto max-w-xl space-y-6" style={brandStyle(ws.brand) as React.CSSProperties}>
      <div className="text-center">
        <Link href="/partner-portal" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground">
          Back to all units
        </Link>
        <h1 className="mt-1 font-display text-3xl font-medium text-brand-gold">{pickable ? `Distribute ${label.toLowerCase()}` : label}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <span className="font-mono">{unit.orderRef}</span>, {unit.product}
        </p>
        {pickable && <p className="mx-auto mt-3 max-w-md text-sm">Choose the student&apos;s open ticket. You check the person before anything is sent.</p>}
      </div>
      {latest && <LiveStatus send={latest} replaced={unit.status === "replaced"} />}
      {pickable && <LivePicker slotId={slotId} unitLabel={`${unit.orderRef}, unit ${unit.position}`} replacement={unit.replacementFor !== null} />}
      <SendHistory sends={earlier} />
    </div>
  );
}
