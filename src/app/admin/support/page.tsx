import { Suspense } from "react";
import Link from "next/link";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { ArrowRight } from "lucide-react";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { aiUsage, supportDrafts, supportKnowledge, supportMessages, supportServers, supportTickets } from "@/lib/db/schema";
import { botConfigured, guildChannels } from "@/lib/support/discord";
import { categoryHealth } from "@/lib/support/eligibility";
import { CATEGORY_LABELS } from "@/lib/support/ai";
import { MetricCard } from "@/components/crm/metric-card";
import { deliverySetupVisible } from "@/lib/delivery/config";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { CategoryNotice } from "@/components/crm/support/category-notice";
import { DraftCard, ModeSwitch, OpenTickets, SyncServersButton } from "@/components/crm/support/support-controls";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support bot" };

const DAY = 86_400_000;
const since = (d: Date | null | undefined) => (d ? Date.now() - d.getTime() : 0);
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const ago = (d: Date | null | undefined) => {
  if (!d) return "";
  const m = Math.floor(since(d) / 60_000);
  return m < 60 ? `${Math.max(m, 0)}m ago` : m < 2880 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
};
const mins = (ms: number) => (ms < 60_000 ? "under 1 min" : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

/** Asks Discord while the rest of the page is already there. Says nothing when Discord cannot be read. */
async function Categories({ server }: { server: typeof supportServers.$inferSelect }) {
  const channels = await guildChannels(server.guildId).catch(() => null);
  return channels && <CategoryNotice {...categoryHealth(channels, server.ticketCategoryIds, server.ticketPrefix)} />;
}

export default async function SupportPage() {
  await requireAdminPage();
  const monthAgo = daysAgo(30);
  const [servers, pending, open, recent, monthTickets, escalatedIds, pendingKnowledge, cost] = await Promise.all([
    db.select().from(supportServers).orderBy(supportServers.createdAt),
    db
      .select({ d: supportDrafts, name: supportTickets.name, summary: supportTickets.summary, opener: supportTickets.openerName })
      .from(supportDrafts)
      .innerJoin(supportTickets, eq(supportTickets.id, supportDrafts.ticketId))
      .where(eq(supportDrafts.status, "pending"))
      .orderBy(desc(supportDrafts.escalate), supportDrafts.createdAt),
    db.select().from(supportTickets).where(inArray(supportTickets.status, ["active", "escalated"])).orderBy(desc(supportTickets.lastActivityAt)),
    db.select().from(supportTickets).where(eq(supportTickets.status, "resolved")).orderBy(desc(supportTickets.resolvedAt)).limit(8),
    db.select().from(supportTickets).where(gte(supportTickets.openedAt, monthAgo)),
    db.selectDistinct({ id: supportDrafts.ticketId }).from(supportDrafts).where(and(eq(supportDrafts.escalate, true), gte(supportDrafts.createdAt, monthAgo))),
    db.select({ n: sql<number>`count(*)::int` }).from(supportKnowledge).where(eq(supportKnowledge.status, "pending")),
    db.select({ micros: sql<number>`coalesce(sum(${aiUsage.costMicros}),0)::bigint` }).from(aiUsage).where(and(eq(aiUsage.feature, "support_bot"), gte(aiUsage.at, monthAgo))),
  ]);

  // Last student message per pending draft, so Aashir sees what is being answered.
  const askedIds = pending.map((p) => p.d.replyToMessageId);
  const asked = askedIds.length
    ? await db.select({ id: supportMessages.discordMessageId, content: supportMessages.content }).from(supportMessages).where(inArray(supportMessages.discordMessageId, askedIds))
    : [];
  const askedText = Object.fromEntries(asked.map((a) => [a.id, a.content]));

  const escalated = new Set(escalatedIds.map((e) => e.id));
  const closed = monthTickets.filter((t) => t.status === "resolved");
  const byBot = closed.filter((t) => !t.humanJoined && !escalated.has(t.id));
  const needed = monthTickets.filter((t) => t.humanJoined || escalated.has(t.id));
  const firsts = monthTickets.filter((t) => t.firstReplyAt).map((t) => t.firstReplyAt!.getTime() - t.openedAt.getTime()).sort((a, b) => a - b);
  const median = firsts.length ? firsts[Math.floor(firsts.length / 2)] : null;
  const server = servers[0];

  return (
    <div className="space-y-8">
      <PageHeader
        marker="support"
        title="Support bot"
        description="ACCSHOPP Support answers account tickets in Discord. It writes, you approve, and anything about refunds, replacements, payments or account access always comes to you."
        action={
          <Link href="/admin/support/knowledge" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground hover:text-foreground">
            knowledge{pendingKnowledge[0]?.n ? ` · ${pendingKnowledge[0].n} to review` : ""} →
          </Link>
        }
      />

      {!botConfigured() ? (
        <p className="mx-auto max-w-xl rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">The bot is not connected yet.</p>
      ) : !server ? (
        <div className="mx-auto flex max-w-xl flex-col items-center gap-3 rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">
          <p>No Discord server set up yet. Once the bot is invited, check for servers.</p>
          <SyncServersButton />
        </div>
      ) : (
        <div className="space-y-2 text-center">
          <ModeSwitch serverId={server.id} mode={server.mode} />
          <p className="font-mono text-[11px] text-muted-foreground">
            {server.name} ·{" "}
            <Link href="/admin/support/settings" className="underline-offset-2 hover:underline">
              {server.ticketCategoryIds.length ? "settings" : "pick the ticket category in settings"}
            </Link>{" "}
            ·{" "}
            <Link href="/admin/support/tickets" className="underline-offset-2 hover:underline">
              ticket preview
            </Link>
            {deliverySetupVisible() && (
              <>
                {" "}
                ·{" "}
                <Link href="/admin/support/delivery" className="underline-offset-2 hover:underline">
                  ticket delivery
                </Link>
              </>
            )}
          </p>
          <Suspense fallback={null}>
            <Categories server={server} />
          </Suspense>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard label="Open tickets" value={open.length} sub={`${open.filter((t) => t.status === "escalated").length} need you`} />
        <MetricCard
          label="Solved by the bot"
          accent="success"
          value={closed.length ? `${Math.round((byBot.length / closed.length) * 100)}%` : "–"}
          sub={`${byBot.length} of ${closed.length} closed, 30 days`}
        />
        <MetricCard accent="cyan" label="First reply" value={median == null ? "–" : mins(median)} sub="typical, 30 days" />
        <MetricCard
          label="Needed a person"
          accent="violet"
          value={monthTickets.length ? `${Math.round((needed.length / monthTickets.length) * 100)}%` : "–"}
          sub={`AI cost $${(Number(cost[0]?.micros ?? 0) / 1_000_000).toFixed(2)}, 30 days`}
        />
      </div>

      <section className="mx-auto max-w-4xl space-y-2">
        <SectionLabel>replies to approve</SectionLabel>
        {pending.length === 0 ? (
          <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">Nothing waiting for you.</p>
        ) : (
          <div className="space-y-3">
            {pending.map((p) => (
              <div key={p.d.id} className={cn("space-y-3 rounded-xl border bg-card p-4", p.d.escalate && "border-brand-warning/50")}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/admin/support/${p.d.ticketId}`} className="font-medium hover:underline">
                    {p.name} {p.opener && <span className="text-sm font-normal text-muted-foreground">· {p.opener}</span>}
                  </Link>
                  <span className={cn("font-mono text-xs", p.d.escalate ? "text-brand-warning" : "text-muted-foreground")}>
                    {p.d.reason ?? (p.d.category ? CATEGORY_LABELS[p.d.category] : "")} · {ago(p.d.createdAt)}
                  </span>
                </div>
                {p.summary && <p className="text-sm text-muted-foreground">{p.summary}</p>}
                {askedText[p.d.replyToMessageId] && (
                  <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">student · </span>
                    {askedText[p.d.replyToMessageId].slice(0, 500)}
                  </p>
                )}
                <DraftCard draftId={p.d.id} body={p.d.body} escalate={p.d.escalate} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="mx-auto max-w-4xl space-y-2">
        <SectionLabel>open tickets</SectionLabel>
        {open.length === 0 ? (
          <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">No open tickets.</p>
        ) : (
          <OpenTickets
            rows={open.map((t) => ({
              id: t.id,
              name: t.name,
              opener: t.openerName,
              category: t.category ? (CATEGORY_LABELS[t.category] ?? t.category) : null,
              status: t.status,
              held: t.aiPaused || t.status === "escalated",
              note: t.status === "escalated" ? "needs you" : t.aiPaused ? "you have it" : "",
              ago: ago(t.lastActivityAt ?? t.openedAt),
            }))}
          />
        )}
      </section>
      <TicketList title="recently closed" empty="No closed tickets yet." rows={recent} />
    </div>
  );
}

function TicketList({ title, empty, rows }: { title: string; empty: string; rows: (typeof supportTickets.$inferSelect)[] }) {
  return (
    <section className="mx-auto max-w-4xl space-y-2">
      <SectionLabel>{title}</SectionLabel>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          {rows.map((t) => (
            <Link key={t.id} href={`/admin/support/${t.id}`} className="flex items-center gap-3 border-b border-border/50 px-4 py-3 text-sm transition-colors last:border-0 hover:bg-muted/40">
              <span className={cn("size-2 shrink-0 rounded-full", t.status === "escalated" ? "bg-brand-warning" : t.status === "resolved" ? "bg-muted-foreground/40" : "bg-primary/60")} aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{t.name}</span>
                {t.openerName && <span className="ml-2 text-muted-foreground">{t.openerName}</span>}
                {t.category && <span className="ml-2 text-muted-foreground">· {CATEGORY_LABELS[t.category] ?? t.category}</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {t.status === "escalated" ? "needs you" : t.aiPaused && t.status !== "resolved" ? "you have it" : ""} {ago(t.lastActivityAt ?? t.openedAt)}
              </span>
              <ArrowRight className="size-3 text-muted-foreground" />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
