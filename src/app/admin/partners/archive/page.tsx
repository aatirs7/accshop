import Link from "next/link";
import { undoArchiveImport } from "@/actions/admin/archive";
import { ActionButton } from "@/components/admin/action-button";
import { ArchiveList } from "@/components/crm/archive-list";
import { LiveArchive } from "@/components/crm/archive-owner";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { listImports, ownerArchive, partnerArchive } from "@/lib/historical/archive";
import { archiveInPortalOn } from "@/lib/historical/switches";

export const dynamic = "force-dynamic";
export const metadata = { title: "Delivery archive" };

/** Old deliveries for reference. Nothing here is counted in sales, stock or money. */
export default async function ArchivePage({ searchParams }: { searchParams: Promise<{ as?: string }> }) {
  await requireAdminPage();
  const [{ as }, imports] = await Promise.all([searchParams, listImports(db)]);
  const active = imports.filter((i) => !i.undoneAt);
  const partner = active.find((i) => i.partnerId === as);
  const partners = [...new Map(active.map((i) => [i.partnerId, i.partnerName]))];
  const links = "underline underline-offset-4";

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/partners", label: "Partners" }}
        marker="archive"
        title="Delivery archive"
        description="Old deliveries from your sheet, for reference only. They are not orders, and no sales, stock or money figure counts them."
        action={
          <>
            <Link href="/admin/partners/archive/preview" className={`${links} inline-flex min-h-11 items-center px-2 text-sm`}>
              Preview with invented rows
            </Link>
            <Link href="/admin/partners/historical" className={`${links} inline-flex min-h-11 items-center px-2 text-sm`}>
              Dry run
            </Link>
          </>
        }
      />

      {active.length === 0 ? (
        <p className="mx-auto max-w-xl rounded-xl border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground">The archive is empty. Nothing was imported yet. Open the preview to see how it will look.</p>
      ) : partner ? (
        <>
          <p className="rounded-xl border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">
            This is what {partner.partnerName}&apos;s members see. {archiveInPortalOn() ? "Partner access is on." : "Partner access is off, so only you can see it now."}{" "}
            <Link href="/admin/partners/archive" className={links}>
              Back to your view
            </Link>
          </p>
          <ArchiveList rows={await partnerArchive(db, partner.partnerId)} />
        </>
      ) : (
        <>
          <LiveArchive rows={await ownerArchive(db)} />
          <p className="text-center text-sm">
            {partners.map(([id, name]) => (
              <Link key={id} href={`/admin/partners/archive?as=${id}`} className={`${links} mx-2 inline-flex min-h-11 items-center`}>
                See it as {name} does
              </Link>
            ))}
          </p>
        </>
      )}

      {imports.length > 0 && !partner && (
        <section className="space-y-2">
          <SectionLabel>imports</SectionLabel>
          <ul className="mx-auto w-full max-w-2xl divide-y divide-border/60 rounded-xl border border-border/60 bg-card/60 px-4">
            {imports.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <span>
                  {i.partnerName}, {i.rows} rows
                  <span className="block text-xs text-muted-foreground">
                    Imported {formatDate(i.at)}
                    {i.undoneAt ? `, undone ${formatDate(i.undoneAt)}` : ""}
                  </span>
                </span>
                {!i.undoneAt && (
                  <ActionButton action={undoArchiveImport.bind(null, i.id)} confirmText={`Take all ${i.rows} rows of this import out of the archive? Warranty years you confirmed on them go too. Your sheet is not touched, and you can import it again.`} successText="Import undone">
                    Undo import
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
