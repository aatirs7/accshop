import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { count, desc, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { bulkInquiries } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";
import { InquiryStatusSelect } from "@/components/admin/queue-actions";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crm/page-header";
import { ActionButton } from "@/components/admin/action-button";
import { restoreInquiry } from "@/actions/admin/partners";
import { notArchived } from "@/lib/inquiries/archive";

export default async function AdminInquiriesPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  await requireAdminPage();
  const archived = (await searchParams).view === "archived";
  const [inquiries, [aside]] = await Promise.all([
    db.query.bulkInquiries.findMany({
      where: archived ? isNotNull(bulkInquiries.archivedAt) : notArchived,
      orderBy: desc(bulkInquiries.createdAt),
    }),
    db.select({ n: count() }).from(bulkInquiries).where(isNotNull(bulkInquiries.archivedAt)),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader marker="inquiries" title="Bulk inquiries" description={<>One-off wholesale requests from the /bulk form.</>} />
      {(archived || aside.n > 0) && (
        <p className="text-center text-sm text-muted-foreground">
          {archived ? "Archived inquiries are kept here and left out of every count. " : ""}
          <Link href={archived ? "/admin/inquiries" : "/admin/inquiries?view=archived"} className="underline hover:text-foreground">
            {archived ? "Back to open inquiries" : `${aside.n} archived`}
          </Link>
        </p>
      )}
      {inquiries.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            {archived ? "Nothing archived." : "No inquiries yet."}
          </CardContent>
        </Card>
      )}
      <div className="space-y-4">
        {inquiries.map((q) => (
          <Card key={q.id}>
            <CardContent className="pt-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="font-medium">
                    {q.name}
                    {q.company && (
                      <span className="ml-2 text-sm text-muted-foreground">
                        {q.company}
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {q.email} · wants {q.quantityInterest ?? "?"} ·{" "}
                    {formatDate(q.createdAt)}
                  </p>
                  {q.message && (
                    <p className="mt-3 max-w-2xl text-sm">{q.message}</p>
                  )}
                  {q.archiveNote && <p className="mt-3 text-xs text-muted-foreground">{q.archiveNote}</p>}
                </div>
                {archived ? (
                  <ActionButton action={restoreInquiry.bind(null, q.id)} successText="Restored">Restore</ActionButton>
                ) : (
                  <InquiryStatusSelect inquiryId={q.id} current={q.status} />
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
