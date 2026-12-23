import { requireAdminPage } from "@/lib/auth-helpers";
import { bulkBuyers } from "@/lib/historical/context";
import { HistoricalDryRun } from "@/components/crm/historical-dry-run";
import { PageHeader } from "@/components/crm/page-header";

export const dynamic = "force-dynamic";
export const metadata = { title: "Historical deliveries" };

export default async function HistoricalPage() {
  await requireAdminPage();
  return (
    <div className="space-y-8">
      <PageHeader back={{ href: "/admin/partners", label: "Partners" }} marker="dry run" title="Historical deliveries" description="See what your old delivery sheet would become, before anything is imported. There is no import on this page." />
      <HistoricalDryRun buyers={await bulkBuyers()} />
    </div>
  );
}
