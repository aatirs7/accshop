import { desc } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { supportKnowledge } from "@/lib/db/schema";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { KnowledgeActions, KnowledgeForm } from "@/components/crm/support/support-controls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bot knowledge" };

const KIND: Record<string, string> = { faq: "Q and A", guide: "Guide", instruction: "Rule", example: "Example reply" };
const SOURCE: Record<string, string> = { manual: "added by you", correction: "from your edit", ticket: "learned from a closed ticket", import: "imported" };

export default async function KnowledgePage() {
  await requireAdminPage();
  const rows = await db.select().from(supportKnowledge).orderBy(desc(supportKnowledge.updatedAt));
  const pending = rows.filter((r) => r.status === "pending");
  const approved = rows.filter((r) => r.status === "approved");

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/support", label: "Support bot" }}
        marker="knowledge"
        title="What the bot knows"
        description="The bot answers only from what is approved here. Add your fixes, FAQs and example replies. New lessons from tickets wait for your OK."
      />

      <section className="mx-auto max-w-3xl space-y-2">
        <SectionLabel>add something</SectionLabel>
        <div className="rounded-xl border bg-card p-4">
          <KnowledgeForm />
        </div>
      </section>

      <List title={`waiting for your ok (${pending.length})`} empty="Nothing to review." rows={pending} />
      <List title={`in use (${approved.length})`} empty="Nothing yet. Add your common fixes above." rows={approved} />
    </div>
  );
}

function List({ title, empty, rows }: { title: string; empty: string; rows: (typeof supportKnowledge.$inferSelect)[] }) {
  return (
    <section className="mx-auto max-w-3xl space-y-2">
      <SectionLabel>{title}</SectionLabel>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="space-y-3">
          {rows.map((k) => (
            <div key={k.id} className="space-y-2 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{k.title}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {KIND[k.kind] ?? k.kind} · {SOURCE[k.source] ?? k.source}
                </span>
              </div>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{k.body}</p>
              <KnowledgeActions item={{ id: k.id, kind: k.kind, title: k.title, body: k.body, status: k.status }} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

