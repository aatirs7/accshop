import { describe, expect, test } from "vitest";
import { categoryHealth, judge, openingMessage } from "@/lib/support/eligibility";
import type { DiscordChannel, DiscordMessage } from "@/lib/support/discord";

const [GUILD, BOT, KING, STUDENT, OTHER, TEAM, ROLE] = ["100", "900", "901", "500", "501", "700", "701"];
const VIEW = "1024";
const channel = (over: Partial<DiscordChannel> = {}, extra: NonNullable<DiscordChannel["permission_overwrites"]> = []): DiscordChannel => ({
  id: "1", type: 0, name: "ticket-0001", parent_id: "10",
  permission_overwrites: [{ id: GUILD, type: 0, allow: "0", deny: VIEW }, { id: TEAM, type: 0, allow: VIEW, deny: "0" }, { id: KING, type: 1, allow: VIEW, deny: "0" }, { id: STUDENT, type: 1, allow: VIEW, deny: "0" }, ...extra],
  ...over,
});
const opening = (mentions = [STUDENT], over: Partial<DiscordMessage> = {}): DiscordMessage => ({ id: "2", channel_id: "1", content: "", timestamp: "", author: { id: KING, username: "Ticket King", bot: true }, attachments: [], embeds: [], mentions: mentions.map((id) => ({ id, username: id })), type: 0, ...over });
const base = { guildId: GUILD, botId: BOT, prefix: "ticket-", approved: ["10", "11"], staffRoleIds: [TEAM], botRoleIds: [ROLE], roles: [] as string[] | null, savedOpenerId: null as string | null };
const say = (o: Partial<Parameters<typeof judge>[0]> = {}) => judge({ channel: channel(), opening: opening(), ...base, ...o });

describe("which tickets can be picked", () => {
  test("one student with their own access, in either approved category", () => {
    expect(say()).toMatchObject({ state: "ready", studentId: STUDENT });
    expect(say({ channel: channel({ parent_id: "11" }), savedOpenerId: STUDENT })).toMatchObject({ state: "ready" });
    expect(say({ channel: channel({}, [{ id: ROLE, type: 0, allow: VIEW, deny: "0" }, { id: BOT, type: 1, allow: VIEW, deny: "0" }]) })).toMatchObject({ state: "ready" });
  });
  test.each([
    ["another category", { channel: channel({ parent_id: "12" }) }, "no"],
    ["not named like a ticket", { channel: channel({ name: "chat" }) }, "no"],
    ["not private", { channel: channel({ permission_overwrites: [{ id: STUDENT, type: 1, allow: VIEW, deny: "0" }] }) }, "no"],
    ["no opening message yet", { opening: null }, "waiting"],
    ["nobody named", { opening: opening([]) }, "confirm"],
    ["two people named", { opening: opening([STUDENT, OTHER]) }, "confirm"],
    ["student left", { roles: null }, "left"],
    ["opener is on the team", { roles: [TEAM] }, "confirm"],
    ["someone was added", { channel: channel({}, [{ id: OTHER, type: 1, allow: VIEW, deny: "0" }]) }, "confirm"],
    ["another role can see it", { channel: channel({}, [{ id: "777", type: 0, allow: VIEW, deny: "0" }]) }, "confirm"],
    ["student lost their access", { opening: opening([OTHER]) }, "confirm"],
    ["saved student differs", { savedOpenerId: OTHER }, "confirm"],
  ] as [string, Partial<Parameters<typeof judge>[0]>, string][])("%s is never ready", (_, o, state) => expect(say(o).state).toBe(state));

  test("only Ticket King with its own entry on the ticket counts as the opening message", () => {
    const c = channel();
    const fake = opening([OTHER], { author: { id: OTHER, username: "Ticket King" } });
    const stranger = opening([OTHER], { author: { id: "666", username: "Ticket King", bot: true } });
    const ours = opening([OTHER], { author: { id: BOT, username: "Ticket King", bot: true } });
    expect(openingMessage(c, [fake, stranger, ours], BOT)).toBeNull();
    expect(openingMessage(c, [fake, stranger, ours, opening()], BOT)?.author.id).toBe(KING);
  });
});

describe("category warnings", () => {
  const cat = (id: string): DiscordChannel => ({ id, type: 4, name: `cat ${id}` });
  const many = (n: number, parent: string) => Array.from({ length: n }, (_, i) => channel({ id: `${parent}-${i}`, parent_id: parent }));
  test.each([[44, "ok"], [45, "nearly full"], [49, "nearly full"], [50, "full"]] as const)("%i of 50 is %s", (n, level) => {
    expect(categoryHealth([cat("10"), ...many(n, "10")], ["10"], "ticket-").categories[0]).toMatchObject({ channels: n, level });
  });
  test("tickets outside the approved categories, and a category that is gone, are reported", () => {
    const r = categoryHealth([cat("10"), cat("12"), ...many(2, "10"), ...many(3, "12"), channel({ id: "x", name: "chat", parent_id: "12" })], ["10", "11"], "ticket-");
    expect(r.overflow).toEqual([{ name: "cat 12", tickets: 3 }]);
    expect(r.categories[1].level).toBe("missing");
  });
});
