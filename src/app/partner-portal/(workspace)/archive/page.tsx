import Link from "next/link";
import { notFound } from "next/navigation";
import { ArchiveList } from "@/components/crm/archive-list";
import { db } from "@/lib/db";
import { partnerArchive } from "@/lib/historical/archive";
import { archiveInPortalOn } from "@/lib/historical/switches";
import { requirePortalMember } from "@/lib/portal/gate";
import { portalCan } from "@/lib/portal/permissions";

export const metadata = { title: "Past deliveries" };

/** Past deliveries of the member's own organization, read only. 404 while its switch is off. */
export default async function PortalArchivePage() {
  const viewer = await requirePortalMember();
  if (!archiveInPortalOn() || !portalCan(viewer, "view_archive")) notFound();
  const rows = await partnerArchive(db, viewer.partnerId);
  return (
    <div className="space-y-8">
      <div className="text-center">
        <Link href="/partner-portal" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground">
          Back to your workspace
        </Link>
        <h1 className="mt-2 font-display text-3xl font-medium text-brand-gold sm:text-4xl">Past deliveries</h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">An archive of older deliveries to {viewer.businessName}. It is read only and holds no sign-in details. Newer units are in your workspace.</p>
      </div>
      {rows.length ? <ArchiveList rows={rows} /> : <p className="rounded-xl border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground">There are no past deliveries here.</p>}
    </div>
  );
}
