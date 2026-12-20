import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdminPage } from "@/lib/auth-helpers";
import { portalOn } from "@/lib/portal/config";
import { previewViewer } from "@/lib/portal/handover";
import { portalWorkspace } from "@/lib/portal/workspace";
import { brandStyle } from "@/lib/portal/brand";
import { formatMoney } from "@/lib/format";
import { OrdersTable, UnitsTable } from "@/components/portal/workspace-tables";

/**
 * What this partner's members see, read through the exact portal queries.
 * Read only: the preview viewer has no permissions, so any edit is refused.
 */
export default async function PortalPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  if (!portalOn()) notFound();
  const { id } = await params;
  const viewer = await previewViewer(db, id);
  if (!viewer) notFound();
  const ws = await portalWorkspace(db, viewer);
  const iso = (x: Date | null) => (x ? x.toISOString() : null);
  return (
    <div className="space-y-6" style={brandStyle(ws.brand) as React.CSSProperties}>
      <div className="rounded-lg border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">
        Preview of the partner portal as {viewer.businessName}&apos;s members see it. Read only.
      </div>
      <h1 className="text-center font-display text-3xl text-brand-gold">{ws.brand.displayName}</h1>
      <p className="text-center text-sm text-muted-foreground">
        {ws.summary.paidUnits} paid units, {formatMoney(ws.summary.paidCents)} paid, {ws.summary.received} received, {ws.summary.waiting} waiting, {ws.summary.distributed} distributed
      </p>
      <UnitsTable units={ws.units.map((u) => ({ ...u, receivedAt: iso(u.receivedAt), distributedAt: iso(u.distributedAt), warrantyEndsAt: iso(u.warrantyEndsAt) }))} />
      <OrdersTable orders={ws.orders.map((o) => ({ ...o, createdAt: o.createdAt.toISOString(), paidAt: iso(o.paidAt) }))} />
    </div>
  );
}
