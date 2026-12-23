import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { supportServers } from "@/lib/db/schema";
import { failure, ticketPreview, type RowState } from "@/lib/support/ticket-preview";
import { CATEGORY_LIMIT } from "@/lib/support/eligibility";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { CategoryNotice } from "@/components/crm/support/category-notice";
import { CheckEveryTicket } from "@/components/crm/support/ticket-preview";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Ticket preview" };

const LABEL: Record<RowState, string> = { ready: "Can be picked", confirm: "Needs you to confirm", waiting: "Not ready yet", left: "Left the server", no: "Cannot be picked", unread: "Not read" };

export default async function TicketPreviewPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const page = Number.parseInt((await searchParams).page ?? "1", 10) || 1;
  const [server] = await db.select({ id: supportServers.id, name: supportServers.name }).from(supportServers).orderBy(supportServers.createdAt).limit(1);
  const p = server ? await ticketPreview(server.id, page).catch((e) => {
    console.error("ticket preview:", failure(e));
    return null;
  }) : null;
  return (
    <div className="space-y-8">
      <PageHeader back={{ href: "/admin/support", label: "Support bot" }} marker="preview" title="Ticket preview" description="Which student each ticket belongs to, checked with Discord each time you open this. Partners and students cannot see it. It sends nothing and links nothing." />
      {!p ? (
        <p role="status" className="mx-auto max-w-xl rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">
          {server ? "Discord could not be read. Try again in a minute." : "No Discord server is set up yet."}
        </p>
      ) : (
        <>
          <CategoryNotice categories={p.categories} overflow={p.overflow} />
          <section className="mx-auto max-w-3xl space-y-2">
            <SectionLabel>approved categories</SectionLabel>
            <ul className="grid gap-2 sm:grid-cols-2">
              {p.categories.map((c) => (
                <li key={c.id} className="flex justify-between gap-4 rounded-xl border bg-card p-4 text-sm">
                  <span className="min-w-0 break-words font-medium">{c.name}</span>
                  <span className="whitespace-nowrap text-muted-foreground">
                    {c.channels} of {CATEGORY_LIMIT}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <CheckEveryTicket serverId={server.id} />
          <section className="mx-auto max-w-3xl space-y-2">
            <SectionLabel>
              {p.total} open tickets, page {p.page} of {p.pages}
            </SectionLabel>
            <ul className="space-y-2">
              {p.rows.map((r) => (
                <li key={r.channelId} className="space-y-1 rounded-xl border bg-card p-4 text-sm">
                  <p className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                    <span className="min-w-0 break-words font-medium">{r.student ?? "Student unknown"}</span>
                    <span className={r.state === "ready" ? "text-brand-success" : "text-brand-warning"}>{LABEL[r.state]}</span>
                  </p>
                  <p className="break-words text-muted-foreground">
                    {r.name} · {r.category} · opened {new Date(r.openedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}
                  </p>
                  <p className="text-muted-foreground">{r.reason}</p>
                </li>
              ))}
            </ul>
            {p.pages > 1 && (
              <nav aria-label="Pages" className="flex justify-center gap-6 pt-2 text-sm">
                {p.page > 1 && <Link className="inline-flex min-h-11 items-center underline" href={`/admin/support/tickets?page=${p.page - 1}`}>Newer</Link>}
                {p.page < p.pages && <Link className="inline-flex min-h-11 items-center underline" href={`/admin/support/tickets?page=${p.page + 1}`}>Older</Link>}
              </nav>
            )}
          </section>
        </>
      )}
    </div>
  );
}
