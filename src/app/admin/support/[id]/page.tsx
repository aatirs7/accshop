import { notFound } from "next/navigation";
import { asc, desc, eq } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { supportDrafts, supportMessages, supportServers, supportTickets } from "@/lib/db/schema";
import { CATEGORY_LABELS } from "@/lib/support/ai";
import { LEFT_BY_OWNER } from "@/lib/support/poll";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { DraftCard, TicketControls } from "@/components/crm/support/support-controls";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ticket" };

const time = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  const ticket = await db.query.supportTickets.findFirst({ where: eq(supportTickets.id, id) });
  if (!ticket) notFound();
  const [server, messages, drafts] = await Promise.all([
    db.query.supportServers.findFirst({ where: eq(supportServers.id, ticket.serverId) }),
    db.select().from(supportMessages).where(eq(supportMessages.ticketId, id)).orderBy(asc(supportMessages.sentAt)),
    db.select().from(supportDrafts).where(eq(supportDrafts.ticketId, id)).orderBy(desc(supportDrafts.createdAt)),
  ]);
  const pending = drafts.find((d) => d.status === "pending");
  // The bot only answers students, so after a team or bot message it is waiting.
  const lastSpeaker = [...messages].reverse().find((m) => m.role === "student" || m.role === "staff" || m.role === "self")?.role;
  const lastStudent = [...messages].reverse().find((m) => m.role === "student");
  const discordUrl = server ? `https://discord.com/channels/${server.guildId}/${ticket.channelId}` : null;
  const state =
    ticket.status === "resolved" ? "Closed" : ticket.status === "escalated" ? "Needs you" : ticket.aiPaused
            ? `Bot paused: ${ticket.pauseReason ?? ""}`
            : lastSpeaker && lastSpeaker !== "student"
              ? "Waiting for the student"
              : lastStudent && drafts.some((d) => d.replyToMessageId === lastStudent.discordMessageId && d.reason === "Nothing to answer")
                ? "Bot read the last message, nothing to answer"
                : lastStudent && drafts.some((d) => d.replyToMessageId === lastStudent.discordMessageId && d.reason === LEFT_BY_OWNER)
                  ? "You left the last message, bot waits for the student"
                  : "Bot is handling it";

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/support", label: "Support bot" }}
        marker="ticket"
        title={ticket.name}
        meta={[ticket.openerName, ticket.category ? CATEGORY_LABELS[ticket.category] : null, state].filter(Boolean).join(" · ")}
        description={ticket.summary ?? undefined}
      />
      <div className="flex flex-col items-center gap-3">
        <TicketControls ticketId={ticket.id} paused={ticket.aiPaused} resolved={ticket.status === "resolved"} />
        {discordUrl && (
          <a href={discordUrl} target="_blank" rel="noreferrer" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground hover:text-foreground">
            open in discord →
          </a>
        )}
      </div>

      {pending && (
        <section className="mx-auto max-w-3xl space-y-2">
          <SectionLabel>{pending.escalate ? "needs you · suggested holding reply" : "reply to approve"}</SectionLabel>
          <div className={cn("rounded-xl border bg-card p-4", pending.escalate && "border-brand-warning/50")}>
            <DraftCard draftId={pending.id} body={pending.body} escalate={pending.escalate} />
          </div>
        </section>
      )}

      <section className="mx-auto max-w-3xl space-y-2">
        <SectionLabel>conversation</SectionLabel>
        <p className="px-1 text-xs text-muted-foreground">Logins, codes, emails and phone numbers are removed before anything is saved. Screenshots are not saved.</p>
        <div className="space-y-2">
          {messages.length === 0 && <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">No messages read yet.</p>}
          {messages.map((m) => (
            <div
              key={m.id}
              className={cn(
                "max-w-[85%] rounded-xl border px-3 py-2 text-sm",
                m.role === "student" ? "mr-auto bg-card" : "ml-auto bg-primary/10",
                m.role === "bot" && "mx-auto bg-muted/40 text-muted-foreground",
              )}
            >
              <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {m.role === "self" ? "ACCSHOPP Support (bot)" : m.authorName}
                {m.role === "staff" && " · team"} · {time(m.sentAt)}
              </div>
              <p className="whitespace-pre-wrap break-words">{m.content || "(no text)"}</p>
              {m.attachments.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Attached: {m.attachments.map((a) => a.name).join(", ")}</p>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
