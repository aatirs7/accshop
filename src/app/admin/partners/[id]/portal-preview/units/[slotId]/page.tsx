import { notFound } from "next/navigation";
import { UnitView } from "@/components/portal/unit-view";
import { db } from "@/lib/db";
import { requireAdminPage } from "@/lib/auth-helpers";
import { stockFieldsFor } from "@/lib/inventory/shared";
import { accentColour } from "@/lib/portal/brand";
import { previewViewer } from "@/lib/portal/handover";
import { portalWorkspace, unitDetailsReady } from "@/lib/portal/workspace";

/** The owner's look at a unit page. Fields stay hidden and can't be opened; no account data is read. */
export default async function PortalUnitPreviewPage({ params }: { params: Promise<{ id: string; slotId: string }> }) {
  await requireAdminPage();
  const { id, slotId } = await params;
  const viewer = await previewViewer(db, id);
  if (!viewer) notFound();
  const ws = await portalWorkspace(db, viewer);
  const unit = ws.units.find((u) => u.id === slotId);
  if (!unit || !unitDetailsReady(unit.status)) notFound();
  const sample = { reviewStatus: "approved", contactKind: null, codeMethod: null };
  return (
    <div className="space-y-6" style={{ "--brand-gold": accentColour(ws.brand.accent) } as React.CSSProperties}>
      <div className="rounded-lg border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">
        Preview of one unit as {viewer.businessName}&apos;s members see it. Read only, and the details never open here.
      </div>
      <UnitView
        preview
        unit={unit}
        shape={{ fields: stockFieldsFor(sample).map(({ field, label }) => ({ field, label })), contactKind: null, codeMethod: null }}
        backHref={`/admin/partners/${id}/portal-preview`}
      />
    </div>
  );
}
