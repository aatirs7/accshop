import Link from "next/link";
import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { deliverySwitches, partners, partnerTicketCategories, supportServers, ticketComparisonRuns, ticketConfirmations, ticketEvidence, users } from "@/lib/db/schema";
import { deliverySetupVisible, envSwitch, requireDelivery, type DeliverySwitch } from "@/lib/delivery/config";
import { sendsOf } from "@/lib/delivery/distributions";
import { discordSignInReady } from "@/lib/delivery/identity";
import { cleanLabel, idEnd } from "@/lib/delivery/text";
import { portalOn } from "@/lib/portal/config";
import { guildChannels } from "@/lib/support/discord";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { CategoryOwner, CompareNow, SwitchCard, TakeBack, UnclearTicket } from "@/components/delivery/owner-controls";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Ticket delivery" };

const SHOWN = 30;
const when = (d: Date | string) => new Date(d).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const SEND: Record<string, string> = { selected: "Checking", notifying: "Checking", notified: "Notified", claimed: "Opened", failed: "Not sent", expired: "Not opened in time", revoked: "Stopped" };
const COUNT: Record<string, string> = {
  checked: "checked",
  new: "new",
  same: "the same",
  changed: "changed",
  closed: "closed",
  hidden: "hidden from the bot",
  moved: "moved",
  failed: "not read",
  left_for_next: "left for the next run",
  confirmations_ended: "confirmations ended",
  categories_nearly_full: "categories nearly full",
  tickets_outside: "tickets outside the ticket categories",
};
const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">{children}</p>;

export default async function DeliveryPage() {
  await requireAdminPage();
  await requireDelivery(deliverySetupVisible);
  const [rows, servers, assigned, orgs, runs, unclear, standing, sends] = await Promise.all([
    db.select().from(deliverySwitches),
    db.select().from(supportServers).orderBy(supportServers.createdAt),
    db.select().from(partnerTicketCategories),
    db.select({ id: partners.id, name: partners.businessName }).from(partners).where(and(eq(partners.status, "approved"), isNotNull(partners.portalEnabledAt))).orderBy(asc(partners.businessName)),
    db.select().from(ticketComparisonRuns).orderBy(desc(ticketComparisonRuns.startedAt)).limit(5),
    db.select().from(ticketEvidence).where(and(eq(ticketEvidence.state, "confirm"), isNull(ticketEvidence.closedAt))).orderBy(asc(ticketEvidence.ticketName)),
    db
      .select({ c: ticketConfirmations, by: users.name, email: users.email })
      .from(ticketConfirmations)
      .innerJoin(users, eq(users.id, ticketConfirmations.confirmedByUserId))
      .where(isNull(ticketConfirmations.endedAt))
      .orderBy(desc(ticketConfirmations.confirmedAt)),
    sendsOf(db, { limit: SHOWN }),
  ]);
  const on = (key: DeliverySwitch) => rows.find((r) => r.key === key)?.enabled === true;
  const names = new Map<string, string>();
  await Promise.all(
    servers.map(async (s) => {
      const channels = await guildChannels(s.guildId).catch(() => []);
      for (const c of channels) names.set(c.id, cleanLabel(c.name));
    }),
  );
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  const confirmed = new Set(standing.map((s) => s.c.channelId));
  const toConfirm = unclear.filter((t) => !confirmed.has(t.channelId));
  const comparing = envSwitch("comparison") && on("comparison");
  return (
    <div className="space-y-10">
      <PageHeader
        back={{ href: "/admin/support", label: "Support bot" }}
        marker="delivery"
        title="Ticket delivery"
        description="Partners send a unit to a student's ticket, and only that student can open it. Each part has its own switch."
        action={
          <Link href="/admin/support/delivery-preview" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            See the whole flow with invented data
          </Link>
        }
      />
      <section className="mx-auto max-w-5xl space-y-3">
        <SectionLabel>switches, in the order to turn them on</SectionLabel>
        <ul className="grid gap-3 md:grid-cols-3">
          <SwitchCard id="comparison" title="1. Nightly comparison" server={envSwitch("comparison")} on={on("comparison")} needs={null} body="Compares every ticket with Discord and lists the ones that need you. It sends nothing." />
          <SwitchCard id="claims" title="2. Claim page and notices" server={envSwitch("claims")} on={on("claims")} needs={discordSignInReady() ? null : "On, but Discord sign-in is not set up"} body="The page a student opens, and the message that leads to it. Switching it off closes every open link at once." />
          <SwitchCard
            id="distribution"
            title="3. Partners can distribute"
            server={envSwitch("distribution")}
            on={on("distribution")}
            needs={!portalOn() ? "On, but the partner portal is off" : envSwitch("claims") && on("claims") ? null : "On, but it waits for the claim page"}
            body="The Distribute button in the partner portal. It works only while the claim page is on."
          />
        </ul>
      </section>

      <section className="mx-auto max-w-3xl space-y-3">
        <SectionLabel>whose tickets are where</SectionLabel>
        <p className="text-center text-sm text-muted-foreground">A partner sees only tickets in its own categories. Give the overflow category to the same partner too.</p>
        {servers.every((s) => s.ticketCategoryIds.length === 0) ? (
          <Empty>No ticket categories are picked in the support settings yet.</Empty>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {servers.flatMap((s) =>
              s.ticketCategoryIds.map((id) => <CategoryOwner key={id} serverId={s.id} categoryId={id} name={names.get(id) ?? `Category ending in ${idEnd(id)}`} partnerId={assigned.find((a) => a.categoryId === id)?.partnerId ?? ""} partners={orgs} />),
            )}
          </ul>
        )}
      </section>

      <section className="mx-auto max-w-3xl space-y-3">
        <SectionLabel>tickets that need you, {toConfirm.length}</SectionLabel>
        {!comparing ? (
          <Empty>Switch on the comparison to find them.</Empty>
        ) : (
          <>
            <CompareNow />
            {toConfirm.length === 0 && <Empty>Nothing to confirm from the last comparison.</Empty>}
            <ul className="space-y-2">
              {toConfirm.slice(0, SHOWN).map((t) => (
                <UnclearTicket key={t.channelId} serverId={t.serverId} channelId={t.channelId} name={t.ticketName} reason={t.reason ?? ""} />
              ))}
            </ul>
            {toConfirm.length > SHOWN && <p className="text-center text-xs text-muted-foreground">{toConfirm.length - SHOWN} more after these.</p>}
          </>
        )}
      </section>

      {standing.length > 0 && (
        <section className="mx-auto max-w-3xl space-y-3">
          <SectionLabel>confirmed by you</SectionLabel>
          <ul className="space-y-2">
            {standing.map(({ c, by, email }) => (
              <li key={c.id} className="space-y-1 rounded-xl border bg-card p-4 text-center text-sm">
                <p className="break-words font-medium">{c.discordName}</p>
                <p className="break-all font-mono text-xs text-muted-foreground">Discord ID {c.discordUserId}</p>
                <p className="break-words text-muted-foreground">
                  {names.get(c.channelId) ?? `Ticket ending in ${idEnd(c.channelId)}`}, confirmed by {by ?? email} on {when(c.confirmedAt)}
                </p>
                <TakeBack id={c.id} kind="confirmation" />
              </li>
            ))}
          </ul>
          <p className="text-center text-xs text-muted-foreground">One ends by itself when the people in its ticket change. When one ends, a link that was not opened yet stops with it.</p>
        </section>
      )}

      <section className="mx-auto max-w-3xl space-y-3">
        <SectionLabel>latest sends</SectionLabel>
        {sends.length === 0 ? (
          <Empty>No unit was sent to a ticket yet.</Empty>
        ) : (
          <ul className="space-y-2">
            {sends.map((s) => (
              <li key={s.id} className="space-y-1 rounded-xl border bg-card p-4 text-center text-sm">
                <p className="break-words font-medium">
                  {s.student} <span className="font-normal text-muted-foreground">in {s.ticket}</span>
                </p>
                <p className={s.state === "claimed" ? "text-brand-success" : "text-muted-foreground"}>
                  {SEND[s.state]}
                  {s.claimedAt ? ` on ${when(s.claimedAt)}` : ""}
                  {s.problem && `: ${s.problem}`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {orgName.get(s.partnerId) ?? "Partner"}, sent by {s.sentBy} on {when(s.createdAt)}
                </p>
                {["selected", "notifying", "notified", "claimed"].includes(s.state) && <TakeBack id={s.id} kind="send" />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mx-auto max-w-3xl space-y-3">
        <SectionLabel>last comparisons</SectionLabel>
        {runs.length === 0 ? (
          <Empty>None yet.</Empty>
        ) : (
          <ul className="space-y-2">
            {runs.map((r) => (
              <li key={r.id} className="space-y-1 rounded-xl border bg-card p-4 text-center text-sm">
                <p className="font-medium">
                  {when(r.startedAt)}, {r.trigger === "nightly" ? "nightly" : "by you"}
                </p>
                <p className="text-muted-foreground">
                  {r.finishedAt
                    ? Object.entries(COUNT)
                        .filter(([k]) => k === "checked" || r.counts?.[k])
                        .map(([k, label]) => `${r.counts?.[k] ?? 0} ${label}`)
                        .join(", ")
                    : "Did not finish"}
                </p>
                {(r.errors ?? []).map((e) => (
                  <p key={e} className="text-brand-warning">
                    {e}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
