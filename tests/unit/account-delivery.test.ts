import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, ne } from "drizzle-orm";
import { render } from "@react-email/components";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { encryptCredential } from "@/lib/crypto/credentials";
import { buildStockPayload } from "@/lib/inventory/intake";
import type { SendOutcome } from "@/lib/email/resend";
import { accessView, openUnit, requestCode, verifyCode } from "@/lib/account-delivery/access";
import { deliverCard } from "@/lib/account-delivery/admin-view";
import { LINK_MS, SESSION_MS, linkToken } from "@/lib/account-delivery/config";
import { cancelDelivery, deliver, endLink, reissue, reserveUnits, resolveUnclear, sendAgain, sentCounts, tryAgain } from "@/lib/account-delivery/send";
import { deleteOrderRows } from "@/lib/orders/admin-edits";
import { markAccountDelivered, recordReplacement, unassignStock } from "@/lib/inventory/slots";

// One isolated in-memory database with invented people and details. Every email is a stand-in.
let db: Database;
let adminId: string, productId: string, supplierId: string;
let n = 0;
const PASSWORD = ["Made", "Up", "Pass", "1"].join("-");
const BY_EMAIL = { contact: "made.up@example.test", contactKind: "email" as const, codeMethod: "mailbox_password" as const, codeAccess: ["Inbox", "Words"].join("-") };
const BY_PHONE = { contact: "+15550100000", contactKind: "phone" as const, codeMethod: "code_link" as const, codeAccess: "https://codes.example.test/made-up" };
const T0 = new Date("2026-12-28T15:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const at = (ms = 0) => () => later(ms);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  [{ id: adminId }] = await db.insert(s.users).values({ email: "admin@example.test", role: "admin" }).returning();
  [{ id: productId }] = await db.insert(s.products).values({ slug: "p", name: "Sample account", tierLabel: "T", followerMin: 0, retailPriceCents: 55000, costCents: 18000 } as never).returning();
  [{ id: supplierId }] = await db.insert(s.suppliers).values({ name: "Synthetic supplier" } as never).returning();
}, 120_000);

type Sent = { to: string; once: string; subject: string; react: React.ReactElement; text: string };
let outbox: Sent[];
let next: SendOutcome;
const mailer = vi.fn(async (m: Sent) => (outbox.push(m), next));
beforeEach(() => {
  outbox = [];
  next = { state: "sent", id: "prov-1" };
  mailer.mockClear();
});

async function stock(count = 1, over: Partial<typeof s.stockAccounts.$inferInsert> = {}) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `stock-${++n}`;
    // Every second one signs in by phone and code link, the way both kinds come in through intake.
    const kind = n % 2 ? BY_EMAIL : BY_PHONE;
    await db.insert(s.stockAccounts).values({ id, supplierId, productId, ...encryptCredential(buildStockPayload({ username: `made_up_${id}`, accountPassword: PASSWORD, ...kind }), id), contactKind: kind.contactKind, codeMethod: kind.codeMethod, reviewStatus: "approved", unitCostCents: 21000, ...over } as never);
    ids.push(id);
  }
  return ids;
}
async function order(quantity = 1, over: Record<string, unknown> = {}) {
  n += 1;
  const email = `buyer${n}@example.test`;
  const [u] = await db.insert(s.users).values({ email }).returning();
  const [o] = await db.insert(s.orders).values({ orderCode: `ACC-T${n}`, userId: u.id, productId, quantity, unitPriceCents: 55000, totalCents: 55000 * quantity, paymentMethod: "zelle", paymentStatus: "paid", paidAt: T0, createdAt: T0, fulfillmentStatus: "sourcing", ...over } as never).returning();
  const ds = [];
  for (let i = 0; i < quantity; i++) ds.push((await db.insert(s.deliverables).values({ orderId: o.id, createdAt: later(i) } as never).returning())[0]);
  return { o, ds, email, userId: u.id };
}
type Made = Awaited<ReturnType<typeof order>>;
async function held(quantity = 1) {
  const made = await order(quantity);
  const ids = await stock(quantity);
  const picks = made.ds.map((d, i) => ({ deliverableId: d.id, stockAccountId: ids[i] }));
  expect(await reserveUnits(db, { orderId: made.o.id, picks, actorUserId: adminId })).toMatchObject({ ok: true });
  return { ...made, picks };
}
const send = (m: Made, picks: { deliverableId: string; stockAccountId: string }[], key = `key-${++n}`, now = at()) => deliver(db, mailer, { orderId: m.o.id, units: picks, recipient: m.email, requestKey: key, actorUserId: adminId }, now);
const units = (orderId: string) => db.select().from(s.deliverables).where(eq(s.deliverables.orderId, orderId)).orderBy(s.deliverables.createdAt);
const links = (deliveryId: string) => db.select().from(s.accountDeliveryLinks).where(eq(s.accountDeliveryLinks.deliveryId, deliveryId)).orderBy(s.accountDeliveryLinks.createdAt);
const tokenIn = (m: Sent) => /account-access#([\w-]{43})/.exec(m.text)![1];
const must = <T extends { ok: boolean }>(r: T) => (expect(r).toMatchObject({ ok: true }), r as Extract<T, { ok: true }>);
const deliveriesOf = (orderId: string) => db.select().from(s.accountDeliveries).where(eq(s.accountDeliveries.orderId, orderId));

/** The buyer: asks for the code, reads it from the email, enters it. */
async function enter(token: string, now = later(HOUR)) {
  outbox = [];
  expect(await requestCode(db, mailer, token, now)).toEqual({ ok: true });
  const code = /code is (\d{6})/.exec(outbox[0].text)![1];
  return { code, to: outbox[0].to, r: await verifyCode(db, token, code, now) };
}

describe("holding stock", () => {
  test("a partner's wholesale order is handed over by hand, never emailed", async () => {
    const m = await held(1);
    await db.update(s.orders).set({ source: "partner" }).where(eq(s.orders.id, m.o.id));
    expect(await send(m, m.picks)).toMatchObject({ ok: false, error: expect.stringContaining("wholesale") });
    expect(outbox).toHaveLength(0);
    must(await markAccountDelivered(db, { ref: { deliverableId: m.ds[0].id }, at: T0 }));
  });
  test("an unpaid order gets no stock and no delivery", async () => {
    const m = await order(1, { paymentStatus: "pending", paidAt: null });
    const [id] = await stock();
    const picks = [{ deliverableId: m.ds[0].id, stockAccountId: id }];
    expect(await reserveUnits(db, { orderId: m.o.id, picks, actorUserId: adminId })).toMatchObject({ ok: false, error: expect.stringContaining("isn't paid") });
    expect(await send(m, picks)).toMatchObject({ ok: false, error: expect.stringContaining("isn't paid") });
    expect(outbox).toHaveLength(0);
    expect(await deliveriesOf(m.o.id)).toHaveLength(0);
  });
  test("the same stock is never given to two orders, also when both ask at once", async () => {
    const [a, b] = [await order(), await order()];
    const [id] = await stock();
    const r = await Promise.all([a, b].map((m) => reserveUnits(db, { orderId: m.o.id, picks: [{ deliverableId: m.ds[0].id, stockAccountId: id }], actorUserId: adminId })));
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await db.select().from(s.accountSlots).where(eq(s.accountSlots.stockAccountId, id))).toHaveLength(1);
  });
  test("several are held together or not at all", async () => {
    const m = await order(2);
    const [good] = await stock();
    const [notApproved] = await stock(1, { reviewStatus: "pending" as never });
    expect(await reserveUnits(db, { orderId: m.o.id, picks: [{ deliverableId: m.ds[0].id, stockAccountId: good }, { deliverableId: m.ds[1].id, stockAccountId: notApproved }], actorUserId: adminId })).toMatchObject({ ok: false });
    expect(await db.select().from(s.accountSlots).where(eq(s.accountSlots.stockAccountId, good))).toHaveLength(0);
  });
  test("another order's account, another product and the same stock twice are refused", async () => {
    const [a, b] = [await order(2), await order()];
    const [x] = await stock();
    const [{ id: other }] = await db.insert(s.products).values({ slug: `other-${n}`, name: "Other", tierLabel: "T", followerMin: 0, retailPriceCents: 1 } as never).returning();
    const [y] = await stock(1, { productId: other });
    const go = (picks: { deliverableId: string; stockAccountId: string }[]) => reserveUnits(db, { orderId: a.o.id, picks, actorUserId: adminId });
    expect(await go([{ deliverableId: b.ds[0].id, stockAccountId: x }])).toMatchObject({ ok: false });
    expect(await go([{ deliverableId: a.ds[0].id, stockAccountId: y }])).toMatchObject({ ok: false, error: expect.stringContaining("different product") });
    expect(await go(a.ds.map((d) => ({ deliverableId: d.id, stockAccountId: x })))).toMatchObject({ ok: false, error: expect.stringContaining("twice") });
  });
});

describe("one press of Deliver", () => {
  test("sends one email and starts the warranty at the moment it was sent", async () => {
    const m = await held();
    const r = must(await send(m, m.picks));
    expect(r).toMatchObject({ state: "sent", linkState: "sent" });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: m.email });
    expect((await units(m.o.id))[0]).toMatchObject({ status: "delivered", deliveredAt: T0 });
    const [o] = await db.select().from(s.orders).where(eq(s.orders.id, m.o.id));
    expect(o.fulfillmentStatus).toBe("delivered");
    expect(outbox[0].text).toContain("Dec 28, 2026 to Jan 11, 2027");
  });
  test("the email has the order, product, count, link, guide and support, and no sign-in detail or long dash", async () => {
    const m = await held(3);
    await send(m, m.picks.slice(0, 2));
    const html = await render(outbox[0].react);
    for (const body of [html.replace(/<!-- -->/g, ""), outbox[0].text]) {
      for (const has of [m.o.orderCode, "Sample account", "2 of the 3 accounts on this order", "/account-access#", "/warm-up-guide"]) expect(body).toContain(has);
      expect(body).not.toContain(PASSWORD);
      expect(body).not.toContain("made_up_");
      expect(body).not.toMatch(/[\u2013\u2014]/);
      expect(body).not.toContain("account-access?");
    }
  });
  test("pressing twice, at once or later, is one delivery and one email", async () => {
    const m = await held();
    const [a, b] = await Promise.all([send(m, m.picks, "same-key"), send(m, m.picks, "same-key")]);
    const c = await send(m, m.picks, "same-key", at(HOUR));
    expect(new Set([a, b, c].map((r) => must(r).deliveryId)).size).toBe(1);
    expect(outbox).toHaveLength(1);
    expect(await send(m, m.picks, "other-key")).toMatchObject({ ok: false });
    expect(outbox).toHaveLength(1);
    expect((await units(m.o.id))[0].deliveredAt).toEqual(T0);
  });
  test("part of an order first and the rest later, each with its own dates", async () => {
    const m = await held(3);
    await send(m, m.picks.slice(0, 1));
    expect(await sentCounts(db, m.o.id)).toEqual({ sent: 1, delivered: 1, total: 3 });
    expect((await db.select().from(s.orders).where(eq(s.orders.id, m.o.id)))[0].fulfillmentStatus).not.toBe("delivered");
    expect(await send(m, m.picks.slice(0, 2), undefined, at(DAY))).toMatchObject({ ok: false, error: expect.stringContaining("already handed over") });
    must(await send(m, m.picks.slice(1), undefined, at(3 * DAY)));
    expect((await units(m.o.id)).map((d) => d.deliveredAt)).toEqual([T0, later(3 * DAY), later(3 * DAY)]);
    expect((await db.select().from(s.orders).where(eq(s.orders.id, m.o.id)))[0].fulfillmentStatus).toBe("delivered");
  });
  test("a changed buyer, changed stock, missing stock or unreadable details stop it", async () => {
    const m = await held();
    await db.update(s.users).set({ email: `moved${n}@example.test` }).where(eq(s.users.id, m.userId));
    expect(await send(m, m.picks)).toMatchObject({ ok: false, error: expect.stringContaining("changed since") });
    await db.update(s.users).set({ email: m.email }).where(eq(s.users.id, m.userId));
    const [other] = await stock();
    expect(await send(m, [{ ...m.picks[0], stockAccountId: other }])).toMatchObject({ ok: false, error: expect.stringContaining("different stock") });
    const bare = await order();
    expect(await send(bare, [{ deliverableId: bare.ds[0].id, stockAccountId: other }])).toMatchObject({ ok: false, error: expect.stringContaining("no stock account") });
    await db.update(s.stockAccounts).set({ authTag: Buffer.alloc(16) }).where(eq(s.stockAccounts.id, m.picks[0].stockAccountId));
    expect(await send(m, m.picks)).toMatchObject({ ok: false, error: expect.stringContaining("can't be read") });
    expect(outbox).toHaveLength(0);
  });
  test("costs, stock and commissions are the same before and after", async () => {
    const m = await held();
    const snap = async () => JSON.stringify([await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, m.picks[0].stockAccountId)), await db.select().from(s.replacements), await db.select({ t: s.orders.totalCents, p: s.orders.paymentStatus }).from(s.orders).where(eq(s.orders.id, m.o.id)), await db.select().from(s.stockAssignments)]);
    const before = await snap();
    const r = must(await send(m, m.picks));
    must(await reissue(db, mailer, { deliveryId: r.deliveryId, recipient: m.email, actorUserId: adminId }, at(HOUR)));
    expect(await snap()).toBe(before);
  });
});

describe("when the email does not go through", () => {
  test("refused: nothing is delivered, and sending again uses a new link and today's date", async () => {
    const m = await held();
    next = { state: "refused", error: "validation_error" };
    const r = must(await send(m, m.picks));
    expect(r).toMatchObject({ state: "failed" });
    expect((await units(m.o.id))[0].deliveredAt).toBeNull();
    expect(await accessView(db, tokenIn(outbox[0]), undefined, later(MIN))).toEqual({ state: "ended" });
    next = { state: "sent", id: "p2" };
    must(await sendAgain(db, mailer, r.deliveryId, adminId, at(DAY)));
    expect((await units(m.o.id))[0].deliveredAt).toEqual(later(DAY));
    expect(tokenIn(outbox[1])).not.toBe(tokenIn(outbox[0]));
    expect(await sendAgain(db, mailer, r.deliveryId, adminId, at(DAY))).toMatchObject({ ok: false });
  });
  test("unclear: nothing is delivered yet, and trying again is the very same email under the same key", async () => {
    const m = await held();
    next = { state: "uncertain", error: "application_error" };
    const r = must(await send(m, m.picks));
    expect(r).toMatchObject({ state: "uncertain" });
    expect((await units(m.o.id))[0].deliveredAt).toBeNull();
    // Its stock can't be taken away while the buyer may hold the link.
    expect(await unassignStock(db, { ref: { deliverableId: m.ds[0].id }, actorUserId: adminId })).toMatchObject({ ok: false, error: expect.stringContaining("isn't settled") });
    next = { state: "sent", id: "p3" };
    must(await tryAgain(db, mailer, r.deliveryId, at(HOUR)));
    expect(outbox[1].once).toBe(outbox[0].once);
    expect(outbox[1].text).toBe(outbox[0].text);
    expect(await render(outbox[1].react)).toBe(await render(outbox[0].react));
    expect((await units(m.o.id))[0].deliveredAt).toEqual(T0);
  });
  test("a refusal on the second try says nothing about the first, so it stays unclear", async () => {
    const m = await held();
    next = { state: "uncertain", error: "application_error" };
    const r = must(await send(m, m.picks));
    next = { state: "refused", error: "rate_limit_exceeded" };
    expect(await tryAgain(db, mailer, r.deliveryId, at(HOUR))).toMatchObject({ state: "uncertain" });
  });
  test("a send that died halfway can be tried after two minutes, but not after a day", async () => {
    const m = await held();
    mailer.mockRejectedValueOnce(new Error("the process stopped"));
    await expect(send(m, m.picks)).rejects.toThrow();
    const [d] = await deliveriesOf(m.o.id);
    expect(d.state).toBe("sending");
    expect(await tryAgain(db, mailer, d.id, at(MIN))).toMatchObject({ ok: false, error: expect.stringContaining("still being sent") });
    expect(await tryAgain(db, mailer, d.id, at(DAY))).toMatchObject({ ok: false, error: expect.stringContaining("too long ago") });
    expect(await tryAgain(db, mailer, d.id, at(3 * MIN))).toMatchObject({ ok: true, state: "sent" });
  });
  test("the owner can settle an unclear one either way", async () => {
    const [a, b] = [await held(), await held()];
    next = { state: "uncertain", error: "application_error" };
    const [ra, rb] = [must(await send(a, a.picks)), must(await send(b, b.picks))];
    expect(await resolveUnclear(db, ra.deliveryId, "arrived", later(HOUR))).toMatchObject({ state: "sent" });
    expect((await units(a.o.id))[0].deliveredAt).toEqual(T0);
    expect(await resolveUnclear(db, rb.deliveryId, "lost", later(HOUR))).toMatchObject({ state: "failed" });
    expect((await units(b.o.id))[0].deliveredAt).toBeNull();
    expect(await accessView(db, tokenIn(outbox[1]), undefined, later(HOUR))).toEqual({ state: "ended" });
    must(await cancelDelivery(db, rb.deliveryId));
    must(await unassignStock(db, { ref: { deliverableId: b.ds[0].id }, actorUserId: adminId }));
  });
  test("a buyer who opens an unclear email settles it, with the date in that email", async () => {
    const m = await held();
    next = { state: "uncertain", error: "application_error" };
    const r = must(await send(m, m.picks));
    next = { state: "sent", id: "c" };
    expect((await enter(tokenIn(outbox[0]), later(2 * DAY))).r).toMatchObject({ ok: true });
    expect((await deliveriesOf(m.o.id))[0]).toMatchObject({ id: r.deliveryId, state: "sent" });
    expect((await units(m.o.id))[0].deliveredAt).toEqual(T0);
  });
});

describe("handing over by hand still works", () => {
  test("a date set by hand is never changed by a delivery", async () => {
    const m = await held();
    next = { state: "uncertain", error: "application_error" };
    const r = must(await send(m, m.picks));
    must(await markAccountDelivered(db, { ref: { deliverableId: m.ds[0].id }, at: later(-DAY) }));
    must(await resolveUnclear(db, r.deliveryId, "arrived", later(HOUR)));
    expect((await units(m.o.id))[0].deliveredAt).toEqual(later(-DAY));
  });
  test("an account handed over by hand can't be delivered again", async () => {
    const m = await held();
    must(await markAccountDelivered(db, { ref: { deliverableId: m.ds[0].id }, at: T0 }));
    expect(await send(m, m.picks)).toMatchObject({ ok: false, error: expect.stringContaining("already handed over") });
    expect((await deliverCard(db, { ...m.o, email: m.email, product: "x" }, T0)).units).toHaveLength(0);
  });
});

describe("the buyer's private page", () => {
  test("the link alone shows nothing about the order", async () => {
    const m = await held();
    await send(m, m.picks);
    const token = tokenIn(outbox[0]);
    expect(await accessView(db, token, undefined, later(HOUR))).toEqual({ state: "code" });
    expect(await openUnit(db, token, undefined, "x", later(HOUR))).toEqual({ ok: false, reason: "code" });
    expect(await accessView(db, "x".repeat(43), undefined, later(HOUR))).toEqual({ state: "invalid" });
    expect(await accessView(db, { a: 1 }, undefined, later(HOUR))).toEqual({ state: "invalid" });
  });
  test("a code goes only to the order's email and opens the accounts in this delivery", async () => {
    const m = await held(2);
    await send(m, m.picks.slice(1));
    const token = tokenIn(outbox[0]);
    const { r, to } = await enter(token);
    expect(to).toBe(m.email);
    const session = must(r).session;
    const v = await accessView(db, token, session, later(HOUR));
    if (v.state !== "open") throw new Error(v.state);
    expect(v.units).toMatchObject([{ state: "ready", warranty: "Warranty: Dec 28, 2026 to Jan 11, 2027" }]);
    expect(JSON.stringify(v)).not.toContain(PASSWORD);
    const o = must(await openUnit(db, token, session, v.units[0].id, later(HOUR)));
    expect(o.fields.map((f) => f.value)).toContain(PASSWORD);
    expect(o.fields.map((f) => f.value)).toContain(`made_up_${m.picks[1].stockAccountId}`);
    const log = JSON.stringify(await db.select().from(s.auditLogs));
    expect(log).toContain("account_delivery.details_opened");
    for (const secret of [PASSWORD, "made_up_", token, session]) expect(log).not.toContain(secret);
    expect(await accessView(db, token, session, later(HOUR + SESSION_MS))).toEqual({ state: "code" });
  });
  test("nothing that opens the page is stored: not the link, the code or the visit", async () => {
    const m = await held();
    const d = must(await send(m, m.picks));
    const token = tokenIn(outbox[0]);
    const { r, code } = await enter(token);
    const saved = JSON.stringify([await links(d.deliveryId), await db.select().from(s.accountAccessCodes), await db.select().from(s.accountAccessSessions)]);
    for (const secret of [token, must(r).session, `"${code}"`]) expect(saved).not.toContain(secret);
  });
  test("wrong codes run out, codes are limited, and one code works once", async () => {
    const m = await held();
    await send(m, m.picks);
    const token = tokenIn(outbox[0]);
    outbox = [];
    await requestCode(db, mailer, token, later(HOUR));
    const code = /code is (\d{6})/.exec(outbox[0].text)![1];
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect(await verifyCode(db, token, wrong, later(HOUR))).toEqual({ ok: false, reason: "wrong" });
    expect(await verifyCode(db, token, code, later(HOUR))).toEqual({ ok: false, reason: "wrong" });
    for (let i = 0; i < 4; i++) expect(await requestCode(db, mailer, token, later(HOUR + i))).toEqual({ ok: true });
    expect(await requestCode(db, mailer, token, later(HOUR + 9))).toEqual({ ok: false, reason: "limit" });
    const last = /code is (\d{6})/.exec(outbox.at(-1)!.text)![1];
    const twice = await Promise.all([verifyCode(db, token, last, later(HOUR + 9)), verifyCode(db, token, last, later(HOUR + 9))]);
    expect(twice.filter((x) => x.ok)).toHaveLength(1);
  });
  test("one buyer's visit opens no other buyer's link or account", async () => {
    const [a, b] = [await held(), await held()];
    await send(a, a.picks);
    await send(b, b.picks);
    const [ta, tb] = outbox.map(tokenIn);
    const sa = must((await enter(ta)).r).session;
    expect(await accessView(db, tb, sa, later(HOUR))).toEqual({ state: "code" });
    const [ub] = await db.select().from(s.accountDeliveryUnits).where(eq(s.accountDeliveryUnits.deliverableId, b.ds[0].id));
    expect(await openUnit(db, ta, sa, ub.id, later(HOUR))).toEqual({ ok: false, reason: "unavailable" });
    expect(await openUnit(db, tb, sa, ub.id, later(HOUR))).toEqual({ ok: false, reason: "code" });
    const own = (await enter(tb)).code;
    expect(await verifyCode(db, ta, own, later(HOUR))).toEqual({ ok: false, reason: "wrong" });
  });
  test("an expired, ended or refunded link opens nothing, even in an open visit", async () => {
    const m = await held();
    const d = must(await send(m, m.picks));
    const token = tokenIn(outbox[0]);
    expect(await accessView(db, token, undefined, later(LINK_MS))).toEqual({ state: "expired" });
    expect(await requestCode(db, mailer, token, later(LINK_MS))).toEqual({ ok: false, reason: "expired" });
    const session = must((await enter(token)).r).session;
    const [u] = await db.select().from(s.accountDeliveryUnits).where(eq(s.accountDeliveryUnits.deliveryId, d.deliveryId));
    await db.update(s.orders).set({ paymentStatus: "refunded" }).where(eq(s.orders.id, m.o.id));
    expect(await openUnit(db, token, session, u.id, later(HOUR))).toEqual({ ok: false, reason: "ended" });
    await db.update(s.orders).set({ paymentStatus: "paid" }).where(eq(s.orders.id, m.o.id));
    must(await openUnit(db, token, session, u.id, later(HOUR)));
    must(await endLink(db, d.deliveryId, later(HOUR)));
    expect(await openUnit(db, token, session, u.id, later(HOUR))).toEqual({ ok: false, reason: "ended" });
    expect(await requestCode(db, mailer, token, later(HOUR))).toEqual({ ok: false, reason: "ended" });
  });
});

describe("a new link and replacements", () => {
  test("a new link ends the old one and changes no date, stock or delivery", async () => {
    const m = await held();
    const d = must(await send(m, m.picks));
    const old = tokenIn(outbox[0]);
    const before = JSON.stringify(await units(m.o.id));
    expect(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: "stranger@example.test", actorUserId: adminId }, at(DAY))).toMatchObject({ ok: false });
    must(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: m.email, actorUserId: adminId }, at(DAY)));
    expect(outbox.at(-1)!.to).toBe(m.email);
    expect(outbox.at(-1)!.text).toContain("Dec 28, 2026 to Jan 11, 2027");
    expect(await accessView(db, old, undefined, later(DAY))).toEqual({ state: "ended" });
    expect((await enter(tokenIn(outbox.at(-1)!), later(DAY))).r).toMatchObject({ ok: true });
    expect(JSON.stringify(await units(m.o.id))).toBe(before);
    expect(await deliveriesOf(m.o.id)).toHaveLength(1);
    expect((await links(d.deliveryId)).filter((l) => !l.revokedAt)).toHaveLength(1);
    // Pressed twice: the second press is told to wait.
    expect(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: m.email, actorUserId: adminId }, at(DAY + 1000))).toMatchObject({ ok: false });
  });
  test("a new link that is refused leaves the delivery as it was, and another can be sent", async () => {
    const m = await held();
    const d = must(await send(m, m.picks));
    next = { state: "refused", error: "validation_error" };
    expect(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: m.email, actorUserId: adminId }, at(DAY))).toMatchObject({ state: "sent", linkState: "failed" });
    next = { state: "sent", id: "z" };
    expect(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: m.email, actorUserId: adminId }, at(DAY + HOUR))).toMatchObject({ state: "sent", linkState: "sent" });
  });
  test("a replaced account stops opening, and its replacement keeps the original warranty dates", async () => {
    const m = await held();
    must(await send(m, m.picks));
    const token = tokenIn(outbox[0]);
    const session = must((await enter(token)).r).session;
    const [spare] = await stock();
    must(await recordReplacement(db, { original: { deliverableId: m.ds[0].id }, stockAccountId: spare, actorUserId: adminId } as never));
    const v = await accessView(db, token, session, later(HOUR));
    expect(v).toMatchObject({ units: [{ state: "replaced" }] });
    const [u] = await db.select().from(s.accountDeliveryUnits).where(eq(s.accountDeliveryUnits.deliverableId, m.ds[0].id));
    expect(await openUnit(db, token, session, u.id, later(HOUR))).toEqual({ ok: false, reason: "replaced" });
    const [r] = await db.select().from(s.deliverables).where(and(eq(s.deliverables.orderId, m.o.id), ne(s.deliverables.id, m.ds[0].id)));
    outbox = [];
    must(await send(m, [{ deliverableId: r.id, stockAccountId: spare }], undefined, at(5 * DAY)));
    expect(outbox[0].text).toContain("Dec 28, 2026 to Jan 11, 2027, kept from the original account");
  });
});

describe("what can be sent can be opened", () => {
  test("email and phone accounts both show every detail their steps mention", async () => {
    const m = await held(4);
    await send(m, m.picks);
    const token = tokenIn(outbox[0]);
    const session = must((await enter(token)).r).session;
    const v = await accessView(db, token, session, later(HOUR));
    if (v.state !== "open") throw new Error(v.state);
    const seen = [];
    for (const u of v.units) {
      const o = must(await openUnit(db, token, session, u.id, later(HOUR)));
      expect(o.fields.map((f) => f.field)).toEqual(["username", "contact", "accountPassword", "codeAccess"]);
      seen.push(o.steps[0]);
    }
    expect(new Set(seen)).toEqual(new Set(["Enter the email.", "Enter the phone number."]));
  });
  test("an account missing something the buyer needs is never sent", async () => {
    const m = await order();
    const id = `stock-${++n}`;
    await db.insert(s.stockAccounts).values({ id, supplierId, productId, ...encryptCredential({ fields: [{ label: "Username", value: "x" }, { label: "Account password", value: PASSWORD }] } as never, id), contactKind: "email", codeMethod: "mailbox_password", reviewStatus: "approved", unitCostCents: 1 } as never);
    const picks = [{ deliverableId: m.ds[0].id, stockAccountId: id }];
    must(await reserveUnits(db, { orderId: m.o.id, picks, actorUserId: adminId }));
    expect(await send(m, picks)).toMatchObject({ ok: false, error: expect.stringContaining("not complete") });
    expect(outbox).toHaveLength(0);
  });
  test("an affiliate's one commission stays exactly as it was, in parts, with a new link, and by hand", async () => {
    const [u] = await db.insert(s.users).values({ email: `aff${++n}@example.test` }).returning();
    const [aff] = await db.insert(s.affiliates).values({ userId: u.id, code: `AFF${n}` } as never).returning();
    const rows = async (orderId: string) => JSON.stringify(await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, orderId)));
    const [a, b] = [await held(2), await held(2)];
    for (const m of [a, b]) {
      await db.update(s.orders).set({ affiliateId: aff.id, referralCode: aff.code } as never).where(eq(s.orders.id, m.o.id));
      await db.insert(s.affiliateCommissions).values({ affiliateId: aff.id, orderId: m.o.id, basisCents: 110000, amountCents: 20000 } as never);
    }
    const before = [await rows(a.o.id), await rows(b.o.id)];
    expect(before[0]).toContain("20000");
    const d = must(await send(a, a.picks.slice(0, 1)));
    must(await send(a, a.picks.slice(1), undefined, at(DAY)));
    must(await reissue(db, mailer, { deliveryId: d.deliveryId, recipient: a.email, actorUserId: adminId }, at(2 * DAY)));
    for (const x of b.ds) must(await markAccountDelivered(db, { ref: { deliverableId: x.id }, at: T0 }));
    expect([await rows(a.o.id), await rows(b.o.id)]).toEqual(before);
  });
});

describe("the admin card and clean up", () => {
  test("shows only this product's spare stock, no link and no detail", async () => {
    const m = await held(2);
    const d = must(await send(m, m.picks.slice(0, 1)));
    const c = await deliverCard(db, { ...m.o, email: m.email, product: "Sample account" }, later(HOUR));
    expect(c).toMatchObject({ recipient: m.email, quantity: 2, units: [{ position: 2 }], deliveries: [{ state: "sent", link: "live", units: "1 account (account 1)" }] });
    const [l] = await links(d.deliveryId);
    for (const secret of [PASSWORD, "made_up_", linkToken(l.id), l.tokenHash]) expect(JSON.stringify(c)).not.toContain(secret);
  });
  test("deleting an order takes its delivery records with it", async () => {
    const m = await held();
    const d = must(await send(m, m.picks));
    await db.transaction((tx) => deleteOrderRows(tx as never, m.o.id));
    expect(await links(d.deliveryId)).toHaveLength(0);
  });
});
