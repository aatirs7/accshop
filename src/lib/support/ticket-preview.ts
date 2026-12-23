import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { supportServers, supportTickets } from "@/lib/db/schema";
import { botUser, channelMessages, DiscordError, displayName, guildChannels, guildMember, type DiscordChannel } from "./discord";
import { categoryHealth, isTicketName, judge, openingMessage, type TicketState } from "./eligibility";

/** Stage A, owner only. Every Discord call here is a read. Nothing is saved, sent or changed. */
export const PAGE_SIZE = 10;
/** "unread" is a ticket Discord did not answer for. It is shown as that and never counted as anything else. */
export type RowState = TicketState | "unread";
export type PreviewRow = { channelId: string; name: string; category: string; openedAt: number; student: string | null; state: RowState; reason: string };

/** What went wrong, for the log: never a name, an id or an address. */
export const failure = (e: unknown) => (e instanceof DiscordError ? `Discord answered ${e.status}` : e instanceof Error ? e.name : "unknown");

/** Discord limits how fast people may be looked up, so lookups wait for each other. */
function inTurn() {
  let last: Promise<unknown> = Promise.resolve();
  return <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = last.then(fn, fn);
    last = next.catch(() => {});
    return next;
  };
}

const born = (id: string) => Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000));

async function setup(serverId: string) {
  const [server] = await db.select().from(supportServers).where(eq(supportServers.id, serverId));
  if (!server) return null;
  const [me, channels, saved] = await Promise.all([
    botUser(),
    guildChannels(server.guildId),
    db.select({ channelId: supportTickets.channelId, openerId: supportTickets.openerId }).from(supportTickets).where(eq(supportTickets.serverId, serverId)),
  ]);
  const mine = (await guildMember(server.guildId, me.id)).roles.filter((r) => !server.staffRoleIds.includes(r));
  const tickets = channels
    .filter((c) => isTicketName(c, server.ticketPrefix) && server.ticketCategoryIds.includes(c.parent_id ?? ""))
    .sort((a, b) => born(b.id) - born(a.id));
  return { server, botId: me.id, botRoleIds: mine, channels, tickets, saved: new Map(saved.map((s) => [s.channelId, s.openerId])), members: new Map<string, Promise<string[] | null>>(), turn: inTurn() };
}
type Setup = NonNullable<Awaited<ReturnType<typeof setup>>>;

async function check(s: Setup, c: DiscordChannel): Promise<PreviewRow> {
  // From the start of the channel, so the opening message is always the first page.
  const opening = openingMessage(c, await channelMessages(c.id, c.id), s.botId);
  const named = opening?.mentions.find((u) => !u.bot);
  const rolesOf = (id: string) => {
    const known = s.members.get(id) ?? s.turn(() => guildMember(s.server.guildId, id)).then((m) => m.roles).catch((e) => {
      if (e instanceof DiscordError && e.status === 404) return null; // left the server
      throw e;
    });
    s.members.set(id, known);
    return known;
  };
  const roles = named ? await rolesOf(named.id) : [];
  const v = judge({ channel: c, guildId: s.server.guildId, botId: s.botId, prefix: s.server.ticketPrefix, approved: s.server.ticketCategoryIds, staffRoleIds: s.server.staffRoleIds, botRoleIds: s.botRoleIds, opening, roles, savedOpenerId: s.saved.get(c.id) ?? null });
  return { channelId: c.id, name: c.name, category: s.channels.find((x) => x.id === c.parent_id)?.name ?? "", openedAt: born(c.id), student: named ? displayName(named) : null, state: v.state, reason: v.reason };
}

/** One ticket that cannot be read never hides the others. */
async function row(s: Setup, c: DiscordChannel): Promise<PreviewRow> {
  try {
    return await check(s, c);
  } catch (e) {
    console.error("ticket preview, one ticket not read:", failure(e));
    return { channelId: c.id, name: c.name, category: s.channels.find((x) => x.id === c.parent_id)?.name ?? "", openedAt: born(c.id), student: null, state: "unread", reason: "Discord did not answer for this ticket. Open the page again to retry" };
  }
}

async function pool<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = await fn(list[k]);
    }
  }));
  return out;
}

/** One page of tickets, newest first. Students are looked up only for the rows shown. */
export async function ticketPreview(serverId: string, page: number) {
  const s = await setup(serverId);
  if (!s) return null;
  const pages = Math.max(1, Math.ceil(s.tickets.length / PAGE_SIZE));
  const at = Math.min(Math.max(1, page), pages);
  return {
    ...categoryHealth(s.channels, s.server.ticketCategoryIds, s.server.ticketPrefix),
    total: s.tickets.length,
    page: at,
    pages,
    rows: await pool(s.tickets.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE), 5, (c) => row(s, c)),
  };
}

/** Counts for every open ticket, for comparing the list with Discord by hand. */
export async function checkEveryTicket(serverId: string): Promise<Record<RowState, number> | null> {
  const s = await setup(serverId);
  if (!s) return null;
  const out: Record<RowState, number> = { ready: 0, confirm: 0, waiting: 0, left: 0, no: 0, unread: 0 };
  for (const r of await pool(s.tickets, 5, (c) => row(s, c))) out[r.state]++;
  return out;
}
