import type { DiscordChannel, DiscordMessage } from "./discord";

/**
 * Stage A of the ticket preview (owner only, read only). Decides from Discord's
 * own data whether a ticket names one student clearly enough to be picked.
 * Names and message text are never evidence; ids and permissions are.
 */
export type TicketState = "ready" | "confirm" | "waiting" | "left" | "no";
export type Verdict = { state: TicketState; reason: string; studentId: string | null };

export const CATEGORY_LIMIT = 50;
export const CATEGORY_WARN = 45;
const VIEW = BigInt(1) << BigInt(10);
const allows = (o: { allow: string; deny: string }) => (BigInt(o.allow) & VIEW) !== BigInt(0);
const denies = (o: { allow: string; deny: string }) => (BigInt(o.deny) & VIEW) !== BigInt(0);

export const isTicketName = (c: DiscordChannel, prefix: string) => c.type === 0 && !!prefix && c.name.startsWith(prefix);

export type CategoryHealth = { id: string; name: string; channels: number; level: "ok" | "nearly full" | "full" | "missing" };
export function categoryHealth(channels: DiscordChannel[], approved: string[], prefix: string): { categories: CategoryHealth[]; overflow: { name: string; tickets: number }[] } {
  const inside = (id: string) => channels.filter((c) => c.parent_id === id).length;
  const categories = approved.map((id) => {
    const cat = channels.find((c) => c.id === id && c.type === 4);
    const n = inside(id);
    return { id, name: cat?.name ?? "Removed category", channels: n, level: !cat ? ("missing" as const) : n >= CATEGORY_LIMIT ? ("full" as const) : n >= CATEGORY_WARN ? ("nearly full" as const) : ("ok" as const) };
  });
  const out = new Map<string, number>();
  for (const c of channels) if (isTicketName(c, prefix) && !approved.includes(c.parent_id ?? "")) out.set(c.parent_id ?? "", (out.get(c.parent_id ?? "") ?? 0) + 1);
  return { categories, overflow: [...out].map(([id, tickets]) => ({ name: channels.find((c) => c.id === id)?.name ?? "no category", tickets })) };
}

/** Ticket King's first message: a bot, not ours, that has its own entry on this ticket. */
export function openingMessage(channel: DiscordChannel, msgs: DiscordMessage[], botId: string): DiscordMessage | null {
  const own = new Set((channel.permission_overwrites ?? []).filter((o) => o.type === 1).map((o) => o.id));
  return msgs.find((m) => m.author.bot && m.author.id !== botId && m.author.username === "Ticket King" && own.has(m.author.id)) ?? null;
}

export function judge(input: {
  channel: DiscordChannel;
  guildId: string;
  botId: string;
  prefix: string;
  approved: string[];
  staffRoleIds: string[];
  /** Roles only our bot holds, which may see tickets. */
  botRoleIds: string[];
  opening: DiscordMessage | null;
  /** The named student's roles, null when they left the server. */
  roles: string[] | null;
  /** Who the support bot saved as the student, if it did. */
  savedOpenerId: string | null;
}): Verdict {
  const { channel: c, opening } = input;
  const no = (state: TicketState, reason: string, studentId: string | null = null): Verdict => ({ state, reason, studentId });
  if (!isTicketName(c, input.prefix) || !input.approved.includes(c.parent_id ?? "")) return no("no", "Not a ticket in an approved category");
  const rules = c.permission_overwrites ?? [];
  const everyone = rules.find((o) => o.type === 0 && o.id === input.guildId);
  if (!everyone || !denies(everyone)) return no("no", "This channel is not private");
  if (!opening) return no("waiting", "Ticket King's opening message is not there yet");
  const named = [...new Set(opening.mentions.filter((u) => !u.bot).map((u) => u.id))];
  if (named.length !== 1) return no("confirm", named.length ? "The opening message names more than one person" : "The opening message names nobody");
  const id = named[0];
  if (input.roles === null) return no("left", "This student left the server. They need to come back and open a new ticket", id);
  if (input.roles.some((r) => input.staffRoleIds.includes(r))) return no("confirm", "The person who opened it has a team role", id);
  const people = rules.filter((o) => o.type === 1 && allows(o) && o.id !== opening.author.id && o.id !== input.botId).map((o) => o.id);
  if (!people.includes(id)) return no("confirm", "The named student has no access of their own to this ticket", id);
  if (people.length > 1) return no("confirm", "Someone else was added to this ticket", id);
  if (rules.some((o) => o.type === 0 && o.id !== input.guildId && allows(o) && !input.staffRoleIds.includes(o.id) && !input.botRoleIds.includes(o.id))) return no("confirm", "A role outside the team can see this ticket", id);
  if (input.savedOpenerId && input.savedOpenerId !== id) return no("confirm", "The support bot saved another person for this ticket", id);
  return { state: "ready", reason: "One student, named by Ticket King and with their own access", studentId: id };
}
