import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerTicketCategories, supportServers, supportTickets, ticketConfirmations, unitDistributions } from "@/lib/db/schema";
import { portalAudit, type Tx } from "@/lib/portal/audit";
import { DiscordError, displayName, type DiscordChannel } from "@/lib/support/discord";
import { isTicketName, judge, openingMessage, type TicketState } from "@/lib/support/eligibility";
import { born, inTurn } from "@/lib/support/reading";
import type { TicketReader } from "./reader";
import { LIVE_STATES } from "./state";
import { cleanLabel } from "./text";

/**
 * Who a ticket belongs to, checked with Discord at the moment of use. The
 * rules are Stage A's own (`judge`); this adds what a send needs on top: team
 * members who claimed a ticket are not counted as a second student, a
 * fingerprint of the evidence, and the owner's saved confirmation.
 */

const VIEW = BigInt(1) << BigInt(10);
const canView = (o: { allow: string }) => (BigInt(o.allow) & VIEW) !== BigInt(0);

type Person = { id: string; name: string; username: string; roles: string[]; bot: boolean };

export type Inspection = {
  channelId: string;
  name: string;
  openedAt: Date;
  state: TicketState;
  reason: string;
  /** The student Ticket King named, when exactly one. */
  studentId: string | null;
  studentName: string | null;
  studentUsername: string | null;
  /** People with their own access who are not on the team: the only ones the owner may confirm. */
  people: { id: string; name: string; username: string }[];
  /** A fingerprint of ids and permissions. Names and message text are not in it, so chatting never changes it. */
  evidenceHash: string;
};

export type ServerContext = Awaited<ReturnType<typeof openServer>>;

/** One server's channel list, read once. `approved` is the ticket categories the caller may use. */
export async function openServer(db: Database, reader: TicketReader, server: typeof supportServers.$inferSelect, approved: string[]) {
  const [me, channels, saved] = await Promise.all([
    reader.botUser(),
    reader.guildChannels(server.guildId),
    db.select({ channelId: supportTickets.channelId, openerId: supportTickets.openerId }).from(supportTickets).where(eq(supportTickets.serverId, server.id)),
  ]);
  const turn = inTurn();
  const members = new Map<string, Promise<Person | null>>();
  /** One person, looked up once and one at a time. Null: not in the server. Any other failure throws. */
  const member = (id: string) => {
    const known =
      members.get(id) ??
      turn(() => reader.guildMember(server.guildId, id)).then(
        (m): Person => ({ id, name: cleanLabel(displayName(m.user)), username: cleanLabel(m.user.username, 40), roles: m.roles, bot: Boolean(m.user.bot) }),
      ).catch((e) => {
        if (e instanceof DiscordError && e.status === 404) return null;
        throw e;
      });
    members.set(id, known);
    return known;
  };
  const botRoleIds = (await reader.guildMember(server.guildId, me.id)).roles.filter((r) => !server.staffRoleIds.includes(r));
  const tickets = channels
    .filter((c) => isTicketName(c, server.ticketPrefix) && approved.includes(c.parent_id ?? ""))
    .sort((a, b) => born(b.id) - born(a.id));
  return { server, approved, botId: me.id, botRoleIds, channels, tickets, saved: new Map(saved.map((s) => [s.channelId, s.openerId])), member, reader };
}

/** Reads one ticket. Throws when Discord does not answer, so a failed lookup is never taken for an answer. */
export async function inspectTicket(ctx: ServerContext, channel: DiscordChannel): Promise<Inspection> {
  const { server, botId } = ctx;
  const staff = (p: Person | null) => Boolean(p?.roles.some((r) => server.staffRoleIds.includes(r)));
  // From the start of the channel, so the opening message is on the first page.
  const opening = openingMessage(channel, await ctx.reader.channelMessages(channel.id, channel.id), botId);
  const named = [...new Set((opening?.mentions ?? []).filter((u) => !u.bot).map((u) => u.id))].sort();
  const namedId = named.length === 1 ? named[0] : null;
  const namedMember = namedId ? await ctx.member(namedId) : null;

  // With Private on Claim, the team member who claims a ticket gets an entry of
  // their own on it. They, and bots, are not a second student.
  const rules = channel.permission_overwrites ?? [];
  const others = rules.filter((o) => o.type === 1 && canView(o) && o.id !== opening?.author.id && o.id !== botId).map((o) => o.id);
  const team = new Set<string>();
  const people: Inspection["people"] = [];
  for (const id of others.slice(0, 15)) {
    const p = await ctx.member(id);
    if (id !== namedId && p && (p.bot || staff(p))) team.add(id);
    else if (p && !p.bot) people.push({ id, name: p.name, username: p.username });
  }
  const seen: DiscordChannel = { ...channel, permission_overwrites: rules.filter((o) => o.type !== 1 || !team.has(o.id)) };

  const savedOpenerId = ctx.saved.get(channel.id) ?? null;
  const v = judge({
    channel: seen,
    guildId: server.guildId,
    botId,
    prefix: server.ticketPrefix,
    approved: ctx.approved,
    staffRoleIds: server.staffRoleIds,
    botRoleIds: ctx.botRoleIds,
    opening,
    roles: namedId ? namedMember?.roles ?? null : [],
    savedOpenerId,
  });
  const everyone = rules.find((o) => o.type === 0 && o.id === server.guildId);
  const evidence = {
    v: 1,
    channel: channel.id,
    private: everyone ? (BigInt(everyone.deny) & VIEW) !== BigInt(0) : false,
    opening: opening ? [opening.id, opening.author.id] : null,
    named,
    left: Boolean(namedId && !namedMember),
    onTeam: staff(namedMember),
    people: others.filter((id) => !team.has(id)).sort(),
    roles: rules.filter((o) => o.type === 0 && o.id !== server.guildId && canView(o) && !server.staffRoleIds.includes(o.id) && !ctx.botRoleIds.includes(o.id)).map((o) => o.id).sort(),
    savedDiffers: Boolean(namedId && savedOpenerId && savedOpenerId !== namedId),
  };
  return {
    channelId: channel.id,
    name: cleanLabel(channel.name, 100),
    openedAt: new Date(born(channel.id)),
    state: v.state,
    reason: v.reason,
    studentId: v.studentId,
    studentName: namedMember?.name ?? (namedId ? cleanLabel(displayName(opening!.mentions.find((u) => u.id === namedId)!)) : null),
    studentUsername: namedMember?.username ?? null,
    people,
    evidenceHash: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
  };
}

export type Student = { id: string; name: string; username: string | null };
export type Resolved = Inspection & { student: Student | null; confirmationId: string | null };

/**
 * Ends a confirmation, whatever ended it, and with it every send that relied
 * on it and was not opened yet: a link stands only while the reason to trust
 * its student does. An opened one is left, because that student has already
 * seen the details; it can be stopped on its own. Null: it had ended before.
 */
export async function endConfirmation(tx: Tx, id: string, reason: "revoked" | "evidence_changed" | "confirmed_again", actorUserId: string | null, now: Date): Promise<number | null> {
  const [row] = await tx
    .update(ticketConfirmations)
    .set({ endedAt: now, endedReason: reason, endedByUserId: actorUserId })
    .where(and(eq(ticketConfirmations.id, id), isNull(ticketConfirmations.endedAt)))
    .returning({ id: ticketConfirmations.id });
  if (!row) return null;
  const why = reason === "revoked" ? "confirmation_revoked" : reason;
  const stopped = await tx
    .update(unitDistributions)
    .set({ state: "revoked", endedAt: now, endedReason: why, endedByUserId: actorUserId })
    .where(and(eq(unitDistributions.confirmationId, id), inArray(unitDistributions.state, [...LIVE_STATES])))
    .returning({ id: unitDistributions.id, partnerId: unitDistributions.partnerId, slotId: unitDistributions.slotId });
  for (const s of stopped) {
    await portalAudit(tx, { partnerId: s.partnerId, actor: actorUserId ? { kind: "admin", userId: actorUserId } : { kind: "system" }, action: "unit.send_revoked", entityType: "unit", entityId: s.slotId, metadata: { distributionId: s.id, reason: why } });
  }
  return stopped.length;
}

/**
 * The student a send may go to, or null. Either Ticket King and the channel's
 * own access agree on one person, or the owner confirmed one and nothing about
 * the ticket has changed since. A confirmation whose evidence changed is ended
 * here for good, so changing it back does not bring it back, and an unopened
 * send that relied on it stops too.
 */
export async function resolveStudent(db: Database, ctx: ServerContext, i: Inspection, now = new Date()): Promise<Resolved> {
  const [saved] = await db.select().from(ticketConfirmations).where(and(eq(ticketConfirmations.channelId, i.channelId), isNull(ticketConfirmations.endedAt)));
  let standing: typeof saved | null = saved ?? null;
  if (standing && standing.evidenceHash !== i.evidenceHash) {
    const { id } = standing;
    await db.transaction((tx) => endConfirmation(tx, id, "evidence_changed", null, now));
    standing = null;
  }
  const none = { ...i, student: null, confirmationId: null };
  if (i.state === "ready" && i.studentId) {
    return { ...i, student: { id: i.studentId, name: i.studentName ?? "No name", username: i.studentUsername }, confirmationId: null };
  }
  if (i.state !== "confirm" || !standing) return none;
  const person = i.people.find((p) => p.id === standing.discordUserId);
  return person ? { ...i, student: person, confirmationId: standing.id } : none;
}

/** A partner's ticket categories, grouped by server. Nothing assigned: nothing to read. */
export async function partnerServers(db: Database, partnerId: string) {
  const rows = await db.select().from(partnerTicketCategories).where(eq(partnerTicketCategories.partnerId, partnerId));
  if (!rows.length) return [];
  const servers = await db.select().from(supportServers).where(inArray(supportServers.id, [...new Set(rows.map((r) => r.serverId))]));
  return servers.map((server) => ({ server, categories: rows.filter((r) => r.serverId === server.id).map((r) => r.categoryId) }));
}
