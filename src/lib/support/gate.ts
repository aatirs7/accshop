import { botConfigured, botGuilds, botUser, DiscordError, guildChannels, guildMember, type DiscordChannel } from "./discord";

/**
 * The every-minute support cron asks Discord, not the database, whether there
 * is anything to do. Neon suspends after 5 idle minutes and bills while awake,
 * so a DB read every minute kept it on around the clock.
 *
 * Stateless: a run goes ahead when a ticket channel was created or written in
 * during the last ACTIVITY_WINDOW_MS (about three cron periods, so one missed
 * or late run is still covered). Once it goes ahead, the poller reads every
 * ticket from its own stored cursor, so anything missed in a gap is caught up
 * then. The route also runs an unconditional full sweep once an hour (see
 * isFullSweepMinute) for work that never moves a channel's last message:
 * deleted (closed) tickets, answers held back by the per-run cap, retries.
 */
export const ACTIVITY_WINDOW_MS = 3 * 60_000;

/** Minute past the hour of the unconditional sweep. Same minute as the Blitz cron, so the DB is awake anyway. */
export const FULL_SWEEP_MINUTE = 13;

const VIEW_CHANNEL = BigInt(1) << BigInt(10);

const snowflakeMs = (id: string) => Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000));

/**
 * Ticket channels are told apart without the DB by their permissions: the
 * ticket tool opens each ticket to the support team role, which the bot also
 * holds, so a text channel with an overwrite that lets the bot (or one of its
 * roles) see it is a ticket candidate. Public chat channels carry no such
 * overwrite, so busy community chat does not wake the database.
 */
export function isTicketCandidate(c: DiscordChannel, botIds: readonly string[]): boolean {
  if (c.type !== 0) return false;
  return (c.permission_overwrites ?? []).some((o) => botIds.includes(o.id) && (BigInt(o.allow) & VIEW_CHANNEL) !== BigInt(0));
}

/** Pure: was any ticket candidate created, or written in, after `since` (ms)? */
export function ticketActivitySince(channels: readonly DiscordChannel[], botIds: readonly string[], since: number): boolean {
  return channels.some(
    (c) =>
      isTicketCandidate(c, botIds) &&
      (snowflakeMs(c.id) > since || (!!c.last_message_id && snowflakeMs(c.last_message_id) > since)),
  );
}

/** The hourly run that ignores the gate. Two minutes wide in case the cron fires a little late. */
export function isFullSweepMinute(now: Date): boolean {
  return (now.getUTCMinutes() - FULL_SWEEP_MINUTE + 60) % 60 < 2;
}

/**
 * Should this minute's poll touch the database? Fails open: if Discord cannot
 * be asked, the poll runs as it always did. A rejected bot token is the one
 * exception, because the poll cannot do anything without it either.
 */
export async function supportPollNeeded(now = new Date()): Promise<{ run: boolean; reason: string }> {
  if (!botConfigured()) return { run: false, reason: "bot not configured" };
  if (isFullSweepMinute(now)) return { run: true, reason: "hourly sweep" };
  try {
    const since = now.getTime() - ACTIVITY_WINDOW_MS;
    const me = await botUser();
    for (const guild of await botGuilds()) {
      const [member, channels] = await Promise.all([guildMember(guild.id, me.id), guildChannels(guild.id)]);
      if (ticketActivitySince(channels, [me.id, ...member.roles], since)) return { run: true, reason: "ticket activity" };
    }
    return { run: false, reason: "no recent ticket activity" };
  } catch (err) {
    if (err instanceof DiscordError && err.status === 401) return { run: false, reason: "bot token rejected" };
    return { run: true, reason: `activity check failed: ${(err as Error).message}` };
  }
}
