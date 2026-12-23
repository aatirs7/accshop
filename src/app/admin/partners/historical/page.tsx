import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { approvedPartners } from "@/lib/historical/archive";
import { bulkBuyers } from "@/lib/historical/context";
import { archiveImportOn } from "@/lib/historical/switches";
import { HistoricalDryRun } from "@/components/crm/historical-dry-run";
import { PageHeader } from "@/components/crm/page-header";

export const dynamic = "force-dynamic";
export const metadata = { title: "Historical deliveries" };

export default async function HistoricalPage() {
  await requireAdminPage();
  const importOn = archiveImportOn();
  return (
    <div className="space-y-8">
      <PageHeader back={{ href: "/admin/partners", label: "Partners" }} marker="dry run" title="Historical deliveries" description={`See what your old delivery sheet would become, before anything is imported. ${importOn ? "After a clean report you can import it to the archive." : "Importing is switched off."}`} />
      <HistoricalDryRun buyers={await bulkBuyers()} partners={importOn ? await approvedPartners(db) : undefined} />
    </div>
  );
}
