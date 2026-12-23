import { PageHeader } from "@/components/crm/page-header";
import { PreviewArchive } from "@/components/crm/archive-owner";
import { requireAdminPage } from "@/lib/auth-helpers";
import { sampleArchive } from "@/lib/historical/sample";

export const metadata = { title: "Delivery archive preview" };

/** Reads and writes nothing: every row is invented, and the buttons only change this screen. */
export default async function ArchivePreviewPage() {
  await requireAdminPage();
  return (
    <div className="space-y-8">
      <p className="mx-auto max-w-2xl rounded-xl border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">Preview. Every row here is invented. Buttons change this screen only, and nothing is saved.</p>
      <PageHeader back={{ href: "/admin/partners/archive", label: "Delivery archive" }} marker="preview" title="Delivery archive, preview" description="How old deliveries will look once your sheet is imported." />
      <PreviewArchive start={sampleArchive()} />
    </div>
  );
}
