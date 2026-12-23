import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The support bot beside a delivery notice. Discord, the AI and every person are made up.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  process.env.DISCORD_BOT_TOKEN = "made-up-bot-token";
  return { db: null as unknown as Database, seen: [] as { lines: unknown; images: string[] }[] };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/support/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/support/ai")>()),
  decide: async (_k: unknown, lines: unknown, images: string[]) => {
    h.seen.push({ lines, images });
    return { action: "reply", category: "general", reply: "Here is how that works.", summary: "Asked a question", confidence: "high", resolved: false };
  },
}));

import { env } from "@/lib/env";
import { setDeliverySwitch } from "@/lib/delivery/config";
import { distributeUnit } from "@/lib/delivery/distributions";
import { discordNoticeSender } from "@/lib/delivery/notice";
import { liveReader } from "@/lib/delivery/reader";
import { idEnd } from "@/lib/delivery/text";
import { HANDOFF_MESSAGE, runSupportPoll } from "@/lib/support/poll";
import { makeWorld, PERSON, type World } from "../fixtures/delivery-world";

let w: World;
let db: Database;
const HOUR = 3_600_000;
const ticket = async () => (await db.select().from(s.supportTickets).where(eq(s.supportTickets.channelId, w.tickets.sam)))[0];
const stored = async () => db.select({ role: s.supportMessages.role, content: s.supportMessages.content }).from(s.supportMessages).innerJoin(s.supportTickets, eq(s.supportTickets.id, s.supportMessages.ticketId)).where(eq(s.supportTickets.channelId, w.tickets.sam)).orderBy(asc(s.supportMessages.sentAt));
const sendUnit = async (n = "one") => {
  const slotId = await w.unit(n, await w.order(w.orgA));
  const r = await distributeUnit(db, { reader: liveReader, sender: discordNoticeSender(db) }, w.ana, { slotId, channelId: w.tickets.sam, idEnd: idEnd(PERSON.sam), requestKey: `request-${n}` });
  if (!r.ok) throw new Error(r.error);
  return r;
};
const image = { id: "1", filename: "screen.png", url: "https://cdn.example.test/screen.png", content_type: "image/png", size: 1000 };

beforeEach(async () => {
  w = await makeWorld();
  db = h.db = w.db;
  h.seen.length = 0;
  env.SUPPORT_ALERT_DISCORD_USER_IDS = "";
  env.UNIT_CLAIMS = "on";
  await setDeliverySwitch(db, "claims", true, w.admin);
  await db.update(s.supportServers).set({ mode: "auto" });
  vi.stubGlobal("fetch", w.discord.fetch);
}, 60_000);
afterEach(() => vi.unstubAllGlobals());

describe("without any delivery, the bot does exactly what it did", () => {
  test("finds the student, stores the talk, answers once, and passes on what it can't", async () => {
    w.discord.say(w.tickets.sam, PERSON.sam, "How do I start? my password: hunter2", { at: Date.now() - HOUR, attachments: [image] });
    const r = await runSupportPoll();
    expect(r).toMatchObject({ servers: 1, tickets: 3, newMessages: 4, decisions: 1, sent: 1, errors: [] });
    expect(await ticket()).toMatchObject({ openerId: PERSON.sam, openerName: "Sam Sample", status: "active", aiPaused: false });
    expect(await stored()).toEqual([
      { role: "bot", content: "Welcome" },
      { role: "student", content: "How do I start? my password: [password removed]" },
      { role: "self", content: "Here is how that works." },
    ]);
    // A screenshot still goes to the AI as before.
    expect(h.seen[0].images).toEqual([image.url]);
    expect((await runSupportPoll()).sent).toBe(0);
    expect(w.discord.sent).toHaveLength(1);
  });

  test("a team member's reply pauses it", async () => {
    w.discord.say(w.tickets.sam, PERSON.sam, "Hello?", { at: Date.now() - HOUR });
    w.discord.say(w.tickets.sam, PERSON.helper, "On it", { at: Date.now() - HOUR + 1000 });
    expect(await runSupportPoll()).toMatchObject({ decisions: 0, sent: 0 });
    expect(await ticket()).toMatchObject({ humanJoined: true, aiPaused: true, pauseReason: "A team member replied" });
  });
});

describe("with a delivery notice", () => {
  test.each(["off", "draft", "auto"])("mode %s: a waiting question is still waiting after a notice, and the notice is never read", async (mode) => {
    const asked = w.discord.say(w.tickets.sam, PERSON.sam, "Is anyone there?", { at: Date.now() - HOUR });
    await sendUnit();
    const notice = w.discord.messages.get(w.tickets.sam)!.at(-1)!;
    await db.update(s.supportServers).set({ mode });
    const r = await runSupportPoll();
    if (mode === "off") return expect(r).toMatchObject({ tickets: 0, sent: 0 });
    expect(h.seen).toHaveLength(1);
    expect(JSON.stringify(h.seen)).not.toMatch(/ACCSHOPP\*\*|claim/);
    const rows = await stored();
    expect(rows.map((x) => x.role)).toEqual(mode === "auto" ? ["bot", "student", "self"] : ["bot", "student"]);
    expect(JSON.stringify(await db.select().from(s.supportMessages))).not.toContain(notice.id);
    const [d] = await db.select().from(s.supportDrafts);
    expect(d.replyToMessageId).toBe(asked.id);
    // It read past the notice, so it is not looked at again.
    expect((await ticket()).lastMessageId).toBe(notice.id);
  });

  test("a notice alone: not a student message, no state change, no answer", async () => {
    await runSupportPoll();
    const before = await ticket();
    await sendUnit();
    expect(await runSupportPoll()).toMatchObject({ newMessages: 0, decisions: 0, sent: 0 });
    expect(await ticket()).toEqual({ ...before, lastMessageId: expect.any(String) });
  });

  test("read before its message id was saved: still recognised, by the link stored beforehand", async () => {
    w.discord.afterPost = async () => {
      w.discord.afterPost = null;
      await runSupportPoll();
    };
    await sendUnit();
    expect((await stored()).map((x) => x.role)).toEqual(["bot"]);
  });

  test("it can never become the proof of who the student is", async () => {
    await sendUnit();
    // The opening message is out of reach, so the notice is the first bot message with a mention.
    const list = w.discord.messages.get(w.tickets.sam)!;
    w.discord.messages.set(w.tickets.sam, list.slice(1));
    await runSupportPoll();
    expect((await ticket()).openerId).toBeNull();
  });

  test("another bot, or a person, posting a claim link is an ordinary message", async () => {
    await sendUnit();
    const { components } = w.discord.messages.get(w.tickets.sam)!.at(-1)!;
    w.discord.say(w.tickets.sam, w.discord.king, "copied", { components });
    w.discord.say(w.tickets.sam, w.discord.bot, "made up link", { components: [{ type: 1, components: [{ type: 2, style: 5, url: `https://example.test/claim/${"x".repeat(43)}` }] }] });
    await runSupportPoll();
    expect((await stored()).map((x) => x.content)).toEqual(["Welcome", "copied", "made up link"]);
  });

  /** The database, except that asking about sends fails. Counts how often that was tried. */
  const sendsUnreadable = () => {
    const tried = { n: 0 };
    h.db = new Proxy(db, {
      get(t, k) {
        if (k !== "select") return Reflect.get(t, k, t);
        return (...a: never[]) => {
          const q = (t.select as (...x: never[]) => ReturnType<typeof t.select>)(...a);
          return new Proxy(q, {
            get: (o, key) =>
              key !== "from"
                ? Reflect.get(o, key, o)
                : (table: never) => {
                    if ((table as unknown) !== s.unitDistributions) return o.from(table);
                    tried.n++;
                    const fails = { where: () => fails, limit: () => Promise.reject(new Error("made-up database failure")) };
                    return fails;
                  },
          });
        };
      },
    }) as Database;
    return tried;
  };

  test("whether a unit was sent can't be read: the screenshot is held back and a person takes over", async () => {
    w.discord.say(w.tickets.sam, PERSON.sam, "It shows this", { at: Date.now() - 60_000, attachments: [image] });
    const tried = sendsUnreadable();
    await runSupportPoll();
    expect(tried.n).toBe(1);
    expect(h.seen.map((x) => x.images)).toEqual([[]]);
    expect(await ticket()).toMatchObject({ status: "escalated", aiPaused: true });
  });

  test("claims closed on the server: sends are never asked about, and the bot answers as it does today", async () => {
    env.UNIT_CLAIMS = "";
    w.discord.say(w.tickets.sam, PERSON.sam, "It shows this", { at: Date.now() - 60_000, attachments: [image] });
    const tried = sendsUnreadable();
    expect(await runSupportPoll()).toMatchObject({ sent: 1, errors: [] });
    expect(tried.n).toBe(0);
    expect(h.seen.map((x) => x.images)).toEqual([[image.url]]);
    expect(await ticket()).toMatchObject({ status: "active", aiPaused: false });
  });

  test("a screenshot after a unit was sent goes to a person, never to the AI", async () => {
    await sendUnit();
    w.discord.say(w.tickets.sam, PERSON.sam, "It shows this", { at: Date.now() - 60_000, attachments: [image] });
    await runSupportPoll();
    expect(h.seen.map((x) => x.images)).toEqual([[]]);
    expect(await ticket()).toMatchObject({ status: "escalated", aiPaused: true });
    expect(w.discord.sent.filter((m) => m.channelId === w.tickets.sam).at(-1)!.body.content).toBe(HANDOFF_MESSAGE);
    // Another ticket is not affected.
    w.discord.say(w.tickets.kim, PERSON.kim, "And mine", { at: Date.now() - 60_000, attachments: [image] });
    await runSupportPoll();
    expect(h.seen.at(-1)!.images).toEqual([image.url]);
  });
});
