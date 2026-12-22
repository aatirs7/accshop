import { notFound } from "next/navigation";
import { UnitView } from "@/components/portal/unit-view";
import { db } from "@/lib/db";
import { brandStyle } from "@/lib/portal/brand";
import { requirePortalMember } from "@/lib/portal/gate";
import { unitDetailsShape } from "@/lib/portal/unit-access";
import { portalWorkspace } from "@/lib/portal/workspace";

/** One handed-over unit. Any unit this member may not open is a plain 404. */
export default async function PortalUnitPage({ params }: { params: Promise<{ slotId: string }> }) {
  const viewer = await requirePortalMember();
  const { slotId } = await params;
  const shape = await unitDetailsShape(db, viewer, slotId);
  if (!shape) notFound();
  const ws = await portalWorkspace(db, viewer);
  const unit = ws.units.find((u) => u.id === slotId);
  if (!unit) notFound();
  return (
    <div style={brandStyle(ws.brand) as React.CSSProperties}>
      <UnitView unit={unit} shape={shape} backHref="/partner-portal" />
    </div>
  );
}
