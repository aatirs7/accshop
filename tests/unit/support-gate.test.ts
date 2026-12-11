import { describe, expect, it } from "vitest";
import { isFullSweepMinute, isTicketCandidate, ticketActivitySince } from "../../src/lib/support/gate";
import type { DiscordChannel } from "../../src/lib/support/discord";

const EPOCH = BigInt(1420070400000);
/** A snowflake for a given time (ms). */
const sf = (ms: number) => ((BigInt(ms) - EPOCH) << BigInt(22)).toString();

const BOT = "900";
const TEAM_ROLE = "700";
const GUILD = "100"; // @everyone role id
const VIEW = String(1 << 10);
const now = Date.UTC(2026, 11, 11, 12, 0, 0);
const since = now - 3 * 60_000;

const ticket = (createdMs: number, lastMs?: number): DiscordChannel => ({
  id: sf(createdMs),
  type: 0,
  name: "ticket-someone",
  parent_id: "1",
  last_message_id: lastMs ? sf(lastMs) : null,
  permission_overwrites: [
    { id: GUILD, type: 0, allow: "0", deny: VIEW },
    { id: TEAM_ROLE, type: 0, allow: VIEW, deny: "0" },
  ],
});
const publicChat = (lastMs: number): DiscordChannel => ({ id: sf(now - 86_400_000 * 30), type: 0, name: "chat", parent_id: "2", last_message_id: sf(lastMs), permission_overwrites: [] });

describe("support cron gate", () => {
  it("treats only channels opened to the bot or its roles as tickets", () => {
    expect(isTicketCandidate(ticket(now - 86_400_000), [BOT, TEAM_ROLE])).toBe(true);
    expect(isTicketCandidate(ticket(now - 86_400_000), [BOT])).toBe(false);
    expect(isTicketCandidate(publicChat(now), [BOT, TEAM_ROLE])).toBe(false);
    // A deny overwrite for the bot's role is not an opening.
    const denied = { ...ticket(now - 1000), permission_overwrites: [{ id: TEAM_ROLE, type: 0, allow: "0", deny: VIEW }] };
    expect(isTicketCandidate(denied, [BOT, TEAM_ROLE])).toBe(false);
    expect(isTicketCandidate({ ...ticket(now), type: 4 }, [BOT, TEAM_ROLE])).toBe(false);
  });

  it("wakes for a recent message or a newly opened ticket, not for public chat", () => {
    const ids = [BOT, TEAM_ROLE];
    expect(ticketActivitySince([ticket(now - 86_400_000, now - 60_000)], ids, since)).toBe(true);
    expect(ticketActivitySince([ticket(now - 30_000)], ids, since)).toBe(true);
    expect(ticketActivitySince([ticket(now - 86_400_000, now - 10 * 60_000)], ids, since)).toBe(false);
    expect(ticketActivitySince([publicChat(now - 1000)], ids, since)).toBe(false);
    expect(ticketActivitySince([], ids, since)).toBe(false);
  });

  it("runs the full sweep at :13 and :14 only", () => {
    expect(isFullSweepMinute(new Date(Date.UTC(2026, 0, 1, 5, 13, 2)))).toBe(true);
    expect(isFullSweepMinute(new Date(Date.UTC(2026, 0, 1, 5, 14, 59)))).toBe(true);
    expect(isFullSweepMinute(new Date(Date.UTC(2026, 0, 1, 5, 12, 59)))).toBe(false);
    expect(isFullSweepMinute(new Date(Date.UTC(2026, 0, 1, 5, 15, 0)))).toBe(false);
  });
});
