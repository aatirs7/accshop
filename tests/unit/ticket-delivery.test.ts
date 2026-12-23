import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database per test. Every organization, person, unit and value is made up.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  process.env.DISCORD_BOT_TOKEN = "made-up-bot-token";
  return { db: null as unknown as Database };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));

import { env } from "@/lib/env";
import { runComparison } from "@/lib/delivery/compare";
import { CLAIM_WINDOW_MS, NOTICE_SETTLE_MS, setDeliverySwitch } from "@/lib/delivery/config";
import { confirmationCandidates, confirmStudent, revokeConfirmation } from "@/lib/delivery/confirm";
import { canSend, distributeUnit, listTickets, revokeSend, sendsOf, settleNotice, tidySends, type SendInput } from "@/lib/delivery/distributions";
import { discordNoticeSender, type NoticeSender } from "@/lib/delivery/notice";
import { liveReader } from "@/lib/delivery/reader";
import { idEnd } from "@/lib/delivery/text";
import { recordReplacement } from "@/lib/inventory/slots";
import { removePartnerMember } from "@/lib/portal/members";
import type { PortalViewer } from "@/lib/portal/sessions";
import { updateOwnUnit } from "@/lib/portal/units";
import { portalWorkspace } from "@/lib/portal/workspace";
import { CAT, HANDOVER, makeWorld, PERSON, sendRow, type World } from "../fixtures/delivery-world";

let w: World;
let db: Database;
let sale: string;
let unit: string;
let keys = 0;
const at = { now: new Date("2026-12-23T12:00:00Z") };
const deps = () => ({ reader: liveReader, sender: discordNoticeSender(db), now: () => at.now });
const pick = (over: Partial<SendInput> = {}): SendInput => ({ slotId: unit, channelId: w.tickets.sam, idEnd: idEnd(PERSON.sam), requestKey: `request-${++keys}`, ...over });
const go = (over: Partial<SendInput> = {}, who: PortalViewer = w.ana) => distributeUnit(db, deps(), who, pick(over));
const later = (ms: number) => (at.now = new Date(at.now.getTime() + ms));
const events = async () => (await db.select().from(s.portalAuditEvents)).map((e) => e.action).filter((a) => a.startsWith("unit."));

beforeEach(async () => {
  w = await makeWorld();
  db = h.db = w.db;
  at.now = new Date();
  env.UNIT_CLAIMS = env.PARTNER_DISTRIBUTION = env.TICKET_COMPARISON = "on";
  env.DISCORD_BOT_TOKEN = "made-up-bot-token";
  for (const k of ["comparison", "claims", "distribution"] as const) await setDeliverySwitch(db, k, true, w.admin);
  vi.stubGlobal("fetch", w.discord.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  sale = await w.order(w.orgA);
  unit = await w.unit("one", sale);
}, 60_000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the ticket list", () => {
  test("shows only this organization's tickets, checked live, from every category it has", async () => {
    w.discord.ticket({ name: "ticket-loose", category: CAT.loose, student: PERSON.lee });
    const r = await listTickets(db, deps(), w.ana, { slotId: unit });
    expect(r.ok && r.tickets.map((t) => [t.ticket, t.student, t.canPick, t.idEnd])).toEqual(
      expect.arrayContaining([["ticket-sam", "Sam Sample", true, "0501"], ["ticket-kim", "Kim Example", true, "0502"]]),
    );
    expect(r.ok && r.total).toBe(2);
    expect(JSON.stringify(r)).not.toContain(PERSON.sam);
  });

  test("searches by ticket name and by a name already on file", async () => {
    await runComparison(db, liveReader, { trigger: "owner" });
    const found = async (q: string) => {
      const r = await listTickets(db, deps(), w.ana, { slotId: unit, q });
      return r.ok ? r.tickets.map((t) => t.ticket) : r.error;
    };
    expect(await found("KIM")).toEqual(["ticket-kim"]);
    expect(await found("sample")).toEqual(["ticket-sam"]);
    expect(await found("nobody here")).toEqual([]);
    expect(await found("lee")).toEqual([]);
  });

  test("a ticket that can't be used says why, and one that isn't read never hides the others", async () => {
    w.discord.allow(w.tickets.kim, PERSON.lee);
    const waiting = w.discord.ticket({ name: "ticket-new", category: CAT.main, student: PERSON.lee, opening: false });
    const broken = w.discord.ticket({ name: "ticket-broken", category: CAT.main, student: PERSON.lee });
    w.discord.intercept = (_, p) => (p === `/channels/${broken}/messages` ? new Response("{}", { status: 500 }) : null);
    const r = await listTickets(db, deps(), w.ana, { slotId: unit });
    if (!r.ok) throw new Error(r.error);
    expect(r.tickets.map((t) => t.canPick)).toEqual([true, false, false, false]);
    const by = new Map(r.tickets.map((t) => [t.channelId, t]));
    expect(by.get(w.tickets.sam)).toMatchObject({ canPick: true, note: null });
    expect(by.get(w.tickets.kim)).toMatchObject({ canPick: false, note: expect.stringContaining("confirm") });
    expect(by.get(waiting)).toMatchObject({ canPick: false, note: expect.stringContaining("few minutes") });
    expect(by.get(broken)).toMatchObject({ canPick: false, note: expect.stringContaining("did not answer") });
  });

  test("names from Discord are only labels: no control or direction characters, one length", async () => {
    w.discord.people.get(PERSON.sam)!.global_name = `\u202Eevil\u0000\n<b>${"x".repeat(200)}`;
    const r = await listTickets(db, deps(), w.ana, { slotId: unit, q: "ticket-sam" });
    const name = r.ok ? r.tickets[0].student! : "";
    expect(name).toMatch(/^evil <b>x+$/);
    expect(name.length).toBeLessThanOrEqual(80);
  });

  test("Discord down, nothing assigned, another organization's unit", async () => {
    w.discord.intercept = () => new Response("{}", { status: 503 });
    expect(await listTickets(db, deps(), w.ana, { slotId: unit })).toMatchObject({ ok: false, error: expect.stringContaining("Discord could not be read") });
    w.discord.intercept = null;
    expect(await listTickets(db, deps(), w.otto, { slotId: unit })).toMatchObject({ ok: false });
    await db.delete(s.partnerTicketCategories);
    expect(await listTickets(db, deps(), w.ana, { slotId: unit })).toMatchObject({ ok: false, error: expect.stringContaining("No ticket categories") });
  });
});

describe("one send", () => {
  test("one press notifies one student once, and notified is not distributed", async () => {
    const r = await go();
    expect(r).toMatchObject({ ok: true, state: "notified" });
    if (!r.ok) return;
    expect(w.discord.sent).toHaveLength(1);
    const d = await sendRow(db, r.id);
    expect(d).toMatchObject({ slotId: unit, partnerId: w.orgA, channelId: w.tickets.sam, recipientDiscordId: PERSON.sam, recipientName: "Sam Sample", createdByMemberId: w.ana.memberId, claimedAt: null });
    expect(d.expiresAt.getTime() - d.notifiedAt!.getTime()).toBe(CLAIM_WINDOW_MS);
    expect(await events()).toEqual(["unit.student_selected", "unit.student_notified"]);
    const ws = await portalWorkspace(db, w.ana);
    expect(ws.units[0]).toMatchObject({ status: "received", distributedAt: null, delivery: { state: "notified", student: "Sam Sample" } });
    expect(ws.summary).toMatchObject({ distributed: 0, notified: 1 });
  });

  test("the notice: fixed words, one mention, a random link kept only as a hash", async () => {
    await go();
    const { body } = w.discord.sent[0];
    const text = JSON.stringify(body);
    expect(body.allowed_mentions).toEqual({ parse: [], users: [PERSON.sam] });
    expect(body.enforce_nonce).toBe(true);
    expect(String(body.nonce).length).toBeLessThanOrEqual(25);
    expect(body.content).toContain("Sample Academy × ACCSHOPP");
    expect(text).not.toMatch(/Sample Account|WS-SAMPLE|made_up_user|Fake-|warranty|TikTok|password|[\u2013\u2014]/i);
    const token = /\/claim\/([A-Za-z0-9_-]{43})"/.exec(text)![1];
    const stored = JSON.stringify(await db.select().from(s.unitDistributions));
    expect(stored).not.toContain(token);
    expect(JSON.stringify(await db.select().from(s.portalAuditEvents))).not.toContain(token);
  });

  test("a partner name can't mention anyone or format the notice", async () => {
    await db.update(s.partners).set({ portalBrand: { displayName: "@everyone <@&1> **x** [a](b)" } }).where(eq(s.partners.id, w.orgA));
    await go();
    const line = String(w.discord.sent[0].body.content).split("\n")[0];
    expect(line).toBe(`<@${PERSON.sam}> **everyone &1 x ab × ACCSHOPP** has something ready for you.`);
  });

  test("the same request again is the same send, in every state; the key can't be reused for something else", async () => {
    const a = await go({ requestKey: "same-request" });
    const b = await go({ requestKey: "same-request" });
    expect(b).toEqual(a);
    expect(w.discord.sent).toHaveLength(1);
    const two = await w.unit("two", sale);
    expect(await go({ requestKey: "same-request", slotId: two })).toMatchObject({ ok: false });
    expect(await go({ requestKey: "same-request", channelId: w.tickets.kim, idEnd: idEnd(PERSON.kim) })).toMatchObject({ ok: false });
    // Another organization's identical key is its own.
    expect(await distributeUnit(db, deps(), w.otto, pick({ requestKey: "same-request" }))).toMatchObject({ ok: false });
    expect(w.discord.sent).toHaveLength(1);
  });

  test("two members press at once: the second lands while the first is still being sent", async () => {
    let second: Awaited<ReturnType<typeof go>> | null = null;
    w.discord.afterPost = async () => {
      w.discord.afterPost = null;
      second = await go({ channelId: w.tickets.kim, idEnd: idEnd(PERSON.kim) }, w.ben);
    };
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
    expect(second).toEqual({ ok: false, error: "Ana already sent this unit to Sam Sample." });
    expect(w.discord.sent).toHaveLength(1);
  });

  test("both past every check before either is saved: the database lets one through", async () => {
    // The second member's whole send runs between the first one's last look and its insert.
    let raced = false;
    const racing = new Proxy(db, {
      get(t, k) {
        if (k !== "transaction" || raced) return Reflect.get(t, k, t);
        return async (fn: never) => {
          raced = true;
          expect(await go({}, w.ben)).toMatchObject({ ok: true });
          return t.transaction(fn);
        };
      },
    }) as Database;
    expect(await distributeUnit(racing, deps(), w.ana, pick())).toMatchObject({ ok: false, error: expect.stringContaining("Ben already sent") });
    // And the index itself, without any of our code in front of it.
    const [d] = await db.select().from(s.unitDistributions);
    const twin = { ...d, id: "twin", requestKey: "twin-request", noticeTokenHash: "twin", noticeMessageId: null, notifiedAt: null };
    for (const state of ["selected", "notifying"]) await expect(db.insert(s.unitDistributions).values({ ...twin, state })).rejects.toThrow();
    await db.insert(s.unitDistributions).values({ ...twin, state: "failed" });
  });

  test("another organization's unit or ticket gets the same answer as one that does not exist", async () => {
    const noUnit = await go({ slotId: "nope" });
    expect(await go({}, w.otto)).toEqual(noUnit);
    const noTicket = await go({ channelId: "999999999999999999" });
    expect(await go({ channelId: w.tickets.other, idEnd: idEnd(PERSON.lee) })).toEqual(noTicket);
    // A forged viewer: another organization's id on a real member.
    expect(await go({}, { ...w.otto, partnerId: w.orgA })).toEqual(noUnit);
    for (const bad of [null, { a: 1 }, ["x"], "", "x".repeat(99)]) expect(await go({ slotId: bad })).toEqual(noUnit);
    for (const bad of [null, "../x", "12", { a: 1 }]) expect(await go({ channelId: bad })).toEqual(noTicket);
    expect(w.discord.sent).toHaveLength(0);
    expect(await db.select().from(s.unitDistributions)).toHaveLength(0);
  });

  test("not received, not paid, under review, no account, replaced, typed in as distributed: refused", async () => {
    const unpaid = await w.order(w.orgA, "unpaid");
    const review = await w.order(w.orgA, "payment_review");
    const cases: Record<string, string> = {
      held: await w.unit("held", sale, { deliveredAt: null }),
      unpaid: await w.unit("unpaid", unpaid),
      review: await w.unit("review", review),
      empty: await w.unit("empty", sale, { stockAccountId: null }),
      original: await w.unit("original", sale),
    };
    await w.unit("fresh", sale, { replacesSlotId: cases.original });
    for (const [k, slotId] of Object.entries(cases)) {
      expect(await go({ slotId }), k).toMatchObject({ ok: false, error: expect.stringContaining("can't be sent") });
      expect(await canSend(db, w.ana, slotId), k).toBe(false);
    }
    expect(await updateOwnUnit(db, w.ana, { slotId: unit, distributedOn: "2026-12-20" })).toMatchObject({ ok: true });
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("typed in") });
    expect(w.discord.sent).toHaveLength(0);
  });

  test("a removed member, a suspended partner and a closed portal can't send, even mid-request", async () => {
    w.discord.intercept = async (m, p) => {
      if (p === `/channels/${w.tickets.sam}/messages`) {
        w.discord.intercept = null;
        await removePartnerMember(db, { memberId: w.ana.memberId, actorUserId: w.admin });
      }
      return null;
    };
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("can't be sent") });
    await db.update(s.partners).set({ status: "suspended" }).where(eq(s.partners.id, w.orgA));
    expect(await go({}, w.ben)).toMatchObject({ ok: false });
    await db.update(s.partners).set({ status: "approved", portalEnabledAt: null }).where(eq(s.partners.id, w.orgA));
    expect(await go({}, w.ben)).toMatchObject({ ok: false });
    expect(w.discord.sent).toHaveLength(0);
  });

  test("several units for one student need one clear yes", async () => {
    await go();
    const two = await w.unit("two", sale);
    expect(await go({ slotId: two })).toMatchObject({ ok: false, ask: "several", error: "Sam Sample already has another unit from your team." });
    const list = await listTickets(db, deps(), w.ana, { slotId: two, q: "sam" });
    expect(list.ok && list.tickets[0].otherUnits).toBe(1);
    expect(await go({ slotId: two, severalOk: true })).toMatchObject({ ok: true });
    // One that ran out is not a unit they have.
    later(CLAIM_WINDOW_MS);
    const three = await w.unit("three", sale);
    expect(await go({ slotId: three })).toMatchObject({ ok: true });
  });

  test("the student changed between the list and the press", async () => {
    expect(await go({ idEnd: idEnd(PERSON.kim) })).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(w.discord.sent).toHaveLength(0);
  });

  test("closed, hidden, moved to another partner or left the server before the press: nothing is sent", async () => {
    const c = w.discord.channels.get(w.tickets.sam)!;
    c.parent_id = CAT.other;
    expect(await go()).toMatchObject({ ok: false });
    c.parent_id = CAT.main;
    c.hidden = true;
    expect(await go()).toMatchObject({ ok: false });
    c.hidden = false;
    w.discord.people.get(PERSON.sam)!.inServer = false;
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("left the server") });
    w.discord.people.get(PERSON.sam)!.inServer = true;
    w.discord.channels.delete(w.tickets.sam);
    expect(await go()).toMatchObject({ ok: false });
    expect(w.discord.sent).toHaveLength(0);
    expect(await db.select().from(s.unitDistributions)).toHaveLength(0);
  });
});

describe("when the notice does not go through", () => {
  const post = (status: number, body = "{}") => {
    w.discord.intercept = (m) => (m === "POST" ? new Response(body, { status }) : null);
  };

  test("a clear no is failed, on record, and the unit can be sent again", async () => {
    post(403);
    const r = await go();
    expect(r).toMatchObject({ ok: true, state: "failed" });
    expect(await events()).toEqual(["unit.student_selected", "unit.send_failed"]);
    w.discord.intercept = null;
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
  });

  test("Discord says slow down once: one message. Three times: not sent", async () => {
    let n = 0;
    w.discord.intercept = (m) => (m === "POST" && n++ === 0 ? Response.json({ retry_after: 0 }, { status: 429 }) : null);
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
    expect(w.discord.sent).toHaveLength(1);
    const two = await w.unit("two", sale);
    w.discord.intercept = (m) => (m === "POST" ? Response.json({ retry_after: 0 }, { status: 429 }) : null);
    const r = await go({ slotId: two, severalOk: true });
    expect(r).toMatchObject({ ok: true, state: "failed" });
    expect(r.ok && (await sendRow(db, r.id)).noticeError).toBe("Discord answered 429");
  });

  test("accepted, but the answer was lost: not called sent or failed, then found by its link", async () => {
    w.discord.afterPost = () => {
      throw new TypeError("fetch failed");
    };
    const r = await go();
    expect(r).toMatchObject({ ok: true, state: "notifying" });
    if (!r.ok) return;
    expect(await go({}, w.ben)).toMatchObject({ ok: false, error: expect.stringContaining("already sent") });
    expect(await events()).toEqual(["unit.student_selected"]);
    expect(await settleNotice(db, deps(), r.id, w.ana)).toBe("notified");
    expect((await sendRow(db, r.id)).noticeMessageId).toBe(w.discord.messages.get(w.tickets.sam)!.at(-1)!.id);
    expect(w.discord.sent).toHaveLength(1);
    // Settling twice records it once.
    await settleNotice(db, deps(), r.id, w.ana);
    expect(await events()).toEqual(["unit.student_selected", "unit.student_notified"]);
  });

  test("never arrived: failed only after a wait and a complete read", async () => {
    w.discord.intercept = (m) => {
      if (m === "POST") throw new TypeError("fetch failed");
      return null;
    };
    const r = await go();
    if (!r.ok) throw new Error(r.error);
    expect(await settleNotice(db, deps(), r.id)).toBe("notifying");
    later(NOTICE_SETTLE_MS - 1);
    expect(await settleNotice(db, deps(), r.id)).toBe("notifying");
    later(1);
    w.discord.intercept = () => new Response("{}", { status: 500 });
    expect(await settleNotice(db, deps(), r.id)).toBe("notifying");
    w.discord.intercept = null;
    expect(await settleNotice(db, deps(), r.id, w.otto)).toBeNull();
    expect(await settleNotice(db, deps(), r.id)).toBe("failed");
  });

  test("the server stopped right after saving: the send is found and settled, never lost", async () => {
    const dies: NoticeSender = { send: () => new Promise(() => {}) };
    void distributeUnit(db, { ...deps(), sender: dies }, w.ana, pick());
    await vi.waitFor(async () => expect((await db.select().from(s.unitDistributions))[0]?.state).toBe("notifying"));
    later(NOTICE_SETTLE_MS);
    expect(await tidySends(db, deps())).toMatchObject({ settled: 1 });
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
  });

  test("the sender refuses by itself while its switch is off, whoever calls it", async () => {
    await setDeliverySwitch(db, "claims", false, w.admin);
    expect(await go()).toMatchObject({ ok: true, state: "failed" });
    await setDeliverySwitch(db, "claims", true, w.admin);
    env.UNIT_CLAIMS = "true";
    expect(await go()).toMatchObject({ ok: true, state: "failed" });
    expect(w.discord.requests.some((r) => r.startsWith("POST"))).toBe(false);
  });
});

describe("stopping, running out and replacing", () => {
  test("revoke before it is opened frees the unit; only this organization or the owner can", async () => {
    const r = await go();
    if (!r.ok) return;
    expect(await revokeSend(db, r.id, { viewer: w.otto })).toMatchObject({ ok: false });
    expect(await revokeSend(db, r.id, { viewer: w.ben }, at.now)).toEqual({ ok: true });
    expect(await revokeSend(db, r.id, { viewer: w.ben }, at.now)).toMatchObject({ ok: false });
    expect(await sendRow(db, r.id)).toMatchObject({ state: "revoked", endedByMemberId: w.ben.memberId, endedReason: "partner" });
    const again = await go();
    expect(again).toMatchObject({ ok: true, state: "notified" });
    expect(again.ok && (await revokeSend(db, again.id, { adminUserId: w.admin }))).toEqual({ ok: true });
  });

  test("revoked while the notice is on its way: it stays revoked and the message is still on record", async () => {
    w.discord.afterPost = async () => {
      const [d] = await db.select().from(s.unitDistributions);
      expect(await revokeSend(db, d.id, { viewer: w.ben }, at.now)).toEqual({ ok: true });
    };
    const r = await go();
    expect(r).toMatchObject({ ok: true, state: "revoked" });
    expect(r.ok && (await sendRow(db, r.id)).noticeMessageId).toBeTruthy();
  });

  test("the last moment of 72 hours, and an old row that nobody swept does not block a new send", async () => {
    const r = await go();
    if (!r.ok) return;
    later(CLAIM_WINDOW_MS - 1);
    expect((await portalWorkspace(db, w.ana, at.now)).units[0].delivery?.state).toBe("notified");
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("already sent") });
    later(1);
    expect((await portalWorkspace(db, w.ana, at.now)).units[0].delivery?.state).toBe("expired");
    expect((await sendRow(db, r.id)).state).toBe("notified");
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
    expect((await sendRow(db, r.id)).state).toBe("expired");
    expect((await sendsOf(db, { partnerId: w.orgA, slotId: unit }, at.now)).map((x) => x.state)).toEqual(["notified", "expired"]);
  });

  test("the student and the date are held while a unit is out; notes are not", async () => {
    const r = await go();
    expect(await updateOwnUnit(db, w.ana, { slotId: unit, studentRef: "Someone else" }, at.now)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, w.ana, { slotId: unit, distributedOn: "2026-12-22" }, at.now)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, w.ana, { slotId: unit, notes: "fine" }, at.now)).toMatchObject({ ok: true });
    if (r.ok) await revokeSend(db, r.id, { viewer: w.ana }, at.now);
    expect(await updateOwnUnit(db, w.ana, { slotId: unit, studentRef: "Someone else" }, at.now)).toMatchObject({ ok: true });
  });

  test("a replacement goes to the same student or asks, and the warranty end never moves", async () => {
    const first = await go();
    if (!first.ok) return;
    const day = 86_400_000;
    await db.update(s.unitDistributions).set({ state: "claimed", claimedAt: at.now, claimedDiscordId: PERSON.sam, claimedName: "Sam Sample", accessEndsAt: new Date(at.now.getTime() + day) }).where(eq(s.unitDistributions.id, first.id));
    const ends = async (id: string) => (await portalWorkspace(db, w.ana, at.now)).units.find((u) => u.id === id)!.warrantyEndsAt?.toISOString();
    const original = await ends(unit);
    expect(original).toBe(new Date(HANDOVER.getTime() + 14 * day).toISOString());
    const spare = await w.stock("spare", { used: false });
    const rep = await recordReplacement(db, { original: { slotId: unit }, stockAccountId: spare, actorUserId: w.admin });
    if (!rep.ok) throw new Error(rep.error);
    // Not handed over yet, so it can't be sent on.
    expect(await go({ slotId: rep.slotId })).toMatchObject({ ok: false });
    await db.update(s.accountSlots).set({ deliveredAt: at.now }).where(eq(s.accountSlots.id, rep.slotId));
    expect(await ends(rep.slotId)).toBe(original);
    const list = await listTickets(db, deps(), w.ana, { slotId: rep.slotId });
    expect(list.ok && list.tickets.find((t) => t.sameAsOriginal)?.student).toBe("Sam Sample");
    expect(await go({ slotId: rep.slotId, channelId: w.tickets.kim, idEnd: idEnd(PERSON.kim) })).toMatchObject({ ok: false, ask: "different" });
    const sent = await go({ slotId: rep.slotId, severalOk: true });
    expect(sent).toMatchObject({ ok: true, state: "notified" });
    expect(sent.ok && (await sendRow(db, sent.id)).originalDistributionId).toBe(first.id);
    expect(await ends(rep.slotId)).toBe(original);
    // The original can never be sent again.
    expect(await go()).toMatchObject({ ok: false });
  });
});

describe("the owner confirms an unclear ticket", () => {
  beforeEach(() => w.discord.allow(w.tickets.sam, PERSON.lee));
  const open = async () => {
    const c = await confirmationCandidates(db, liveReader, w.server.id, w.tickets.sam);
    if (!c.ok) throw new Error(c.error);
    return c.ticket;
  };
  const yes = async (discordUserId = PERSON.sam) => {
    const r = await confirmStudent(db, liveReader, { serverId: w.server.id, channelId: w.tickets.sam, discordUserId, evidenceHash: (await open()).evidenceHash, actorUserId: w.admin }, at.now);
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };

  test("ambiguous, then confirmed, then sent; who, when and which id are kept", async () => {
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("confirm") });
    const t = await open();
    expect(t.people.map((p) => p.id).sort()).toEqual([PERSON.sam, PERSON.lee].sort());
    const id = await yes();
    const [c] = await db.select().from(s.ticketConfirmations);
    expect(c).toMatchObject({ id, discordUserId: PERSON.sam, confirmedByUserId: w.admin, reason: "Someone else was added to this ticket", endedAt: null });
    expect(c.confirmedAt.getTime()).toBe(at.now.getTime());
    // Chatting does not change the evidence.
    w.discord.say(w.tickets.sam, PERSON.sam, "hello again");
    const r = await go();
    expect(r).toMatchObject({ ok: true, state: "notified" });
    expect(r.ok && (await sendRow(db, r.id)).confirmationId).toBe(id);
  });

  test("the evidence changed: void for good, even if it changes back", async () => {
    await yes();
    w.discord.allow(w.tickets.sam, PERSON.kim);
    expect(await go()).toMatchObject({ ok: false });
    const [c] = await db.select().from(s.ticketConfirmations);
    expect(c.endedReason).toBe("evidence_changed");
    const ch = w.discord.channels.get(w.tickets.sam)!;
    ch.permission_overwrites = ch.permission_overwrites.filter((o) => o.id !== PERSON.kim);
    expect(await go()).toMatchObject({ ok: false });
    expect(w.discord.sent).toHaveLength(0);
  });

  test("the ticket changed while the owner was looking, a stranger, or a clear ticket: refused", async () => {
    const { evidenceHash } = await open();
    const input = { serverId: w.server.id, channelId: w.tickets.sam, discordUserId: PERSON.sam, evidenceHash, actorUserId: w.admin };
    expect(await confirmStudent(db, liveReader, { ...input, discordUserId: PERSON.kim })).toMatchObject({ ok: false, error: expect.stringContaining("no access") });
    w.discord.allow(w.tickets.sam, PERSON.kim);
    expect(await confirmStudent(db, liveReader, input)).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    const kim = await confirmationCandidates(db, liveReader, w.server.id, w.tickets.kim);
    expect(kim.ok && (await confirmStudent(db, liveReader, { ...input, channelId: w.tickets.kim, discordUserId: PERSON.kim, evidenceHash: kim.ticket.evidenceHash }))).toMatchObject({ ok: false, error: expect.stringContaining("already clear") });
    expect(await db.select().from(s.ticketConfirmations)).toHaveLength(0);
  });

  test("one standing confirmation per ticket; taking it back stops what was not opened yet", async () => {
    await yes(PERSON.lee);
    const second = await yes();
    expect(await db.select().from(s.ticketConfirmations).where(isNull(s.ticketConfirmations.endedAt))).toHaveLength(1);
    const r = await go();
    expect(await revokeConfirmation(db, second, w.admin, at.now)).toEqual({ ok: true, stopped: 1 });
    expect(await revokeConfirmation(db, second, w.admin, at.now)).toMatchObject({ ok: false });
    expect(r.ok && (await sendRow(db, r.id))).toMatchObject({ state: "revoked", endedReason: "confirmation_revoked" });
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("confirm") });
  });

  test("the evidence changed after a send: the unopened link stops with it, once, on record", async () => {
    await yes();
    const r = await go();
    if (!r.ok) throw new Error(r.error);
    // A team member claiming the ticket is routine and changes nothing.
    w.discord.allow(w.tickets.sam, PERSON.helper);
    expect((await runComparison(db, liveReader, { trigger: "nightly" })).counts.confirmations_ended).toBe(0);
    expect((await sendRow(db, r.id)).state).toBe("notified");
    w.discord.allow(w.tickets.sam, PERSON.kim);
    for (let i = 0; i < 2; i++) await runComparison(db, liveReader, { trigger: "nightly" });
    expect(await sendRow(db, r.id)).toMatchObject({ state: "revoked", endedReason: "evidence_changed", endedByUserId: null, endedByMemberId: null });
    const stops = (await db.select().from(s.portalAuditEvents)).filter((e) => e.action === "unit.send_revoked");
    expect(stops).toMatchObject([{ actorKind: "system", entityId: unit, partnerId: w.orgA, metadata: { distributionId: r.id, reason: "evidence_changed" } }]);
    // Free to be sent again once the owner says who it is.
    await yes();
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
  });

  test("the evidence changed after it was opened: the student keeps it", async () => {
    await yes();
    const r = await go();
    if (!r.ok) throw new Error(r.error);
    await db.update(s.unitDistributions).set({ state: "claimed", claimedAt: at.now, claimedDiscordId: PERSON.sam, claimedName: "Sam Sample", accessEndsAt: new Date(at.now.getTime() + 86_400_000) }).where(eq(s.unitDistributions.id, r.id));
    w.discord.allow(w.tickets.sam, PERSON.kim);
    await runComparison(db, liveReader, { trigger: "nightly" });
    expect((await sendRow(db, r.id)).state).toBe("claimed");
  });

  test("confirmed as someone else: the unopened link to the first person stops", async () => {
    await yes(PERSON.lee);
    const r = await go({ idEnd: idEnd(PERSON.lee) });
    await yes(PERSON.sam);
    expect(r.ok && (await sendRow(db, r.id))).toMatchObject({ state: "revoked", endedReason: "confirmed_again" });
  });

  test("taken back while the member is confirming", async () => {
    const id = await yes();
    const racing = new Proxy(db, {
      get(t, k) {
        if (k !== "transaction") return Reflect.get(t, k, t);
        return async (fn: never) => {
          await t.update(s.ticketConfirmations).set({ endedAt: at.now, endedReason: "revoked" }).where(eq(s.ticketConfirmations.id, id));
          return t.transaction(fn);
        };
      },
    }) as Database;
    expect(await distributeUnit(racing, deps(), w.ana, pick())).toMatchObject({ ok: false, error: expect.stringContaining("took back") });
  });
});

describe("Private on Claim", () => {
  test("a team member who claims a ticket is not a second student", async () => {
    w.discord.claimPrivately(w.tickets.sam, PERSON.helper);
    expect(await go()).toMatchObject({ ok: true, state: "notified" });
  });
  test("a failed role lookup never counts as 'not on the team'", async () => {
    w.discord.claimPrivately(w.tickets.sam, PERSON.helper);
    w.discord.intercept = (_, p) => (p.endsWith(`/members/${PERSON.helper}`) ? new Response("{}", { status: 500 }) : null);
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("Discord could not be read") });
  });
  test("a stranger added to a ticket is still a reason to ask", async () => {
    w.discord.allow(w.tickets.sam, PERSON.kim);
    expect(await go()).toMatchObject({ ok: false, error: expect.stringContaining("confirm") });
  });
  test("a team member who opened a ticket needs the owner", async () => {
    const t = w.discord.ticket({ name: "ticket-helper", category: CAT.main, student: PERSON.helper });
    expect(await go({ channelId: t, idEnd: idEnd(PERSON.helper) })).toMatchObject({ ok: false, error: expect.stringContaining("confirm") });
  });
});

describe("the nightly comparison", () => {
  const run = () => runComparison(db, liveReader, { trigger: "nightly", now: () => at.now });
  const row = async (id: string) => (await db.select().from(s.ticketEvidence).where(eq(s.ticketEvidence.channelId, id)))[0];

  test("new, same, changed, hidden, closed, moved and back again", async () => {
    expect((await run()).counts).toMatchObject({ checked: 3, new: 3, failed: 0 });
    expect((await run()).counts).toMatchObject({ same: 3 });
    w.discord.allow(w.tickets.kim, PERSON.lee);
    w.discord.claimPrivately(w.tickets.sam, PERSON.helper, false);
    w.discord.channels.delete(w.tickets.other);
    expect((await run()).counts).toMatchObject({ changed: 1, hidden: 1, closed: 1 });
    // Hidden is not closed, and what was known stays.
    expect(await row(w.tickets.sam)).toMatchObject({ result: "hidden", closedAt: null, studentId: PERSON.sam });
    expect((await row(w.tickets.other)).closedAt).not.toBeNull();
    w.discord.channels.get(w.tickets.sam)!.hidden = false;
    w.discord.channels.get(w.tickets.kim)!.parent_id = CAT.loose;
    expect((await run()).counts).toMatchObject({ checked: 2, same: 1, moved: 1, tickets_outside: 1 });
  });

  test("a ticket that can't be read is recorded on its own row, keeps its evidence, and the rest go on", async () => {
    await run();
    const before = await row(w.tickets.sam);
    w.discord.intercept = (_, p) => (p === `/channels/${w.tickets.sam}/messages` ? new Response("{}", { status: 500 }) : null);
    await run();
    expect((await run()).counts).toMatchObject({ failed: 1, same: 2 });
    expect(await row(w.tickets.sam)).toMatchObject({ result: "failed", error: "Discord answered 500", failures: 2, evidenceHash: before.evidenceHash });
    w.discord.intercept = null;
    await run();
    expect(await row(w.tickets.sam)).toMatchObject({ result: "same", error: null, failures: 0 });
  });

  test("the whole list unreadable: no ticket is judged, the run still ends", async () => {
    await run();
    w.discord.intercept = (_, p) => (p.endsWith("/channels") ? new Response("{}", { status: 503 }) : null);
    const r = await run();
    expect(r).toMatchObject({ errors: ["Discord answered 503"], counts: { checked: 0, closed: 0 } });
    const runs = await db.select().from(s.ticketComparisonRuns);
    expect(runs.every((x) => x.finishedAt)).toBe(true);
  });

  test("Discord keeps saying slow down: it stops asking and leaves the rest for next time", async () => {
    for (let i = 0; i < 8; i++) w.discord.ticket({ name: `ticket-more-${i}`, category: CAT.main, student: PERSON.lee });
    w.discord.intercept = (_, p) => (p.endsWith("/messages") ? Response.json({ retry_after: 0 }, { status: 429 }) : null);
    const r = await run();
    expect(r.counts).toMatchObject({ failed: 3, left_for_next: 8 });
    expect(r.errors).toEqual(["Discord asked us to slow down"]);
    w.discord.intercept = null;
    expect((await run()).counts).toMatchObject({ checked: 11, failed: 0 });
  }, 30_000);

  test("a full category and tickets outside are counted; a changed ticket ends its confirmation", async () => {
    for (let i = 0; i < 44; i++) w.discord.channels.set(`40000000000000${1000 + i}`, { id: `40000000000000${1000 + i}`, type: 0, name: "notes", parent_id: CAT.main, permission_overwrites: [] });
    w.discord.allow(w.tickets.sam, PERSON.lee);
    const c = await confirmationCandidates(db, liveReader, w.server.id, w.tickets.sam);
    if (c.ok) await confirmStudent(db, liveReader, { serverId: w.server.id, channelId: w.tickets.sam, discordUserId: PERSON.sam, evidenceHash: c.ticket.evidenceHash, actorUserId: w.admin });
    expect((await run()).counts).toMatchObject({ categories_nearly_full: 1, confirmations_ended: 0 });
    w.discord.allow(w.tickets.sam, PERSON.kim);
    expect((await run()).counts).toMatchObject({ confirmations_ended: 1 });
  });

  test("it only reads Discord, and with no confirmation at stake changes nothing but its own records", async () => {
    await go();
    const others = async () => JSON.stringify([await db.select().from(s.unitDistributions), await db.select().from(s.accountSlots), await db.select().from(s.supportTickets), await db.select().from(s.portalAuditEvents)]);
    const before = await others();
    w.discord.requests = [];
    await run();
    expect(await others()).toBe(before);
    expect(w.discord.requests.every((r) => r.startsWith("GET"))).toBe(true);
  });
});

test("a ticket closed after the notice keeps its send; a new ticket is checked from the start", async () => {
  const r = await go();
  w.discord.channels.delete(w.tickets.sam);
  await runComparison(db, liveReader, { trigger: "nightly" });
  expect(r.ok && (await sendRow(db, r.id)).state).toBe("notified");
  const reopened = w.discord.ticket({ name: "ticket-sam", category: CAT.main, student: PERSON.sam });
  if (r.ok) await revokeSend(db, r.id, { viewer: w.ana });
  expect(await go({ channelId: reopened })).toMatchObject({ ok: true, state: "notified" });
  const live = await db.select().from(s.unitDistributions).where(and(eq(s.unitDistributions.slotId, unit), eq(s.unitDistributions.state, "notified")));
  expect(live.map((d) => d.channelId)).toEqual([reopened]);
});
