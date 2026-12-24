import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The real checkout, the real payment code and an in-memory database. Only the
// card provider's web address is stubbed: nothing is sent, charged or emailed.
const h = vi.hoisted(() => ({ db: null as unknown as Database, pushes: [] as { title: string; body: string }[], pushFails: false }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async (p: { title: string; body: string }) => { if (h.pushFails && p.title.startsWith("Card")) throw new Error("push down"); h.pushes.push(p); } }));
vi.mock("@/lib/promo-status", () => ({ activePromoCodes: async () => ({ SAVE20: 2000 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));

import { continueOrder, startCheckout, type CheckoutResult } from "@/actions/checkout";
import { siteStatus } from "@/lib/admin/orders-view";
import { CARD_NOT_OPENED, cardFailureReason, cardFailureReasons, isHeld } from "@/lib/orders/card-fallback";
import { blitzConfig, blitzLive, cardState, confirmBlitzOrder, saveBlitzSettings, sweepBlitzOrders } from "@/lib/payments/blitz";
import { paymentCopy } from "@/lib/payments/copy";

let db: Database;
let keys: string[] = [];
type Answer = { status: number; body: unknown } | Error;
let card: (key: string) => Answer | Promise<Answer>;
const REFUSED: Answer = { status: 503, body: { message: "Merchant account is not ready" } };
const opened = (id: string): Answer => ({ status: 200, body: { data: { orderId: id, redirectUrl: `https://card.example.test/${id}` } } });

const form = (o: Record<string, string | number>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, String(v)); return f; };
type Out = { to?: string; r?: CheckoutResult };
const run = (p: Promise<CheckoutResult>): Promise<Out> => p.then((r) => ({ r }), (e: Error) => { if (!e.message.startsWith("REDIRECT")) throw e; return { to: e.message.slice(9) }; });
const start = (email: string, more: Record<string, string | number> = {}) => run(startCheckout(null, form({ productSlug: "cf-p", quantity: 1, email, method: "blitz", agreeTerms: "on", ...more })));
const go = (orderCode: string, choice: string) => run(continueOrder(null, form({ orderCode, choice })));
const row = async (code: string) => (await db.query.orders.findFirst({ where: eq(s.orders.orderCode, code) }))!;
const all = () => db.select().from(s.orders);
const logs = async (id: string) => db.select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, id), eq(s.auditLogs.action, CARD_NOT_OPENED)));
const alerts = () => h.pushes.filter((p) => p.title === "Card page did not open");
let n = 0;
const held = async (more = {}) => { const email = `cf-${++n}@example.test`; card = () => REFUSED; const o = await start(email, more); return { email, o, code: o.r!.held!.orderCode }; };

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  await db.insert(s.products).values({ slug: "cf-p", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 55000, costCents: 18000 } as never);
  await saveBlitzSettings({ apiKey: ["bk", "live", "madeup0000"].join("_"), processor: "STRIPE", enabled: true, updatedBy: "test" });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (!String(url).endsWith("/integration/checkout")) return new Response(JSON.stringify({ status: "OPEN" }), { status: 200 });
    const key = JSON.parse(String(init.body)).idempotencyKey as string;
    keys.push(key);
    const a = await card(key);
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}, 120_000);
beforeEach(() => { keys = []; h.pushes = []; h.pushFails = false; vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); });

describe("the card page does not open", () => {
  test("the order is kept, the reason saved, the owner told once and proven apps offered", async () => {
    const { o, code } = await held();
    expect(o.r!.held).toEqual({ orderCode: code, totalCents: 55000, methods: [{ id: "paypal", label: "PayPal" }, { id: "venmo", label: "Venmo" }], card: true });
    expect(o.r!.error).toContain("nothing was charged");
    expect(o.r!.error).not.toMatch(/blitz|merchant/i);
    const x = await row(code);
    expect([x.paymentStatus, x.paymentMethod, x.blitzOrderId]).toEqual(["pending", "blitz", null]);
    expect((await cardFailureReasons([x.id])).get(x.id)).toBe("Blitz 503: Merchant account is not ready");
    await go(code, "blitz");
    await go(code, "blitz");
    expect(await logs(x.id)).toHaveLength(3);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].body).toContain("Merchant account is not ready");
    expect(new Set(keys).size).toBe(3);
  });

  test("a failed log or alert never reaches the buyer", async () => {
    h.pushFails = true;
    expect((await held()).o.r!.held).toBeTruthy();
  });

  test("the reason never carries a key or an address", () => {
    const e = Object.assign(new Error(`bad ${["bk", "live", "abc123"].join("_")} for ${["a", "b.test"].join("@")}`), { name: "BlitzError" });
    expect(cardFailureReason(e)).toBe("bad [key] for [email]");
    expect(cardFailureReason(Object.assign(new Error("x"), { name: "TimeoutError" }))).toMatch(/in time/);
    expect(cardFailureReason(new TypeError("fetch failed to 10.0.0.1"))).toBe("The card provider could not be reached.");
  });

  test("it is not a payment to confirm, and the hourly check skips it", async () => {
    const x = await row((await held()).code);
    expect(siteStatus(x)).toBeNull();
    expect((await db.select().from(s.orders).where(isHeld)).map((o) => o.id)).toContain(x.id);
    expect(await confirmBlitzOrder(x.orderCode)).toEqual({ kind: "not_blitz" });
    expect((await sweepBlitzOrders()).errors).toBe(0);
    expect((await row(x.orderCode)).paymentStatus).toBe("pending");
  });
});

describe("going on with the same order", () => {
  test("a second try opens the card page with a new key and never a second order", async () => {
    const { code } = await held();
    const before = (await all()).length;
    card = () => opened("bz-retry");
    expect((await go(code, "blitz")).to).toBe("https://card.example.test/bz-retry");
    expect((await row(code)).blitzOrderId).toBe("bz-retry");
    expect(keys.at(-1)).toMatch(/a55000n2$/);
    expect(await all()).toHaveLength(before);
    // The page exists now: neither an app nor a second card page.
    for (const c of ["paypal", "blitz"]) expect((await go(code, c)).r).toMatchObject({ ok: false, error: expect.stringContaining("already open") });
    expect((await row(code)).paymentMethod).toBe("blitz");
  });

  test("paying by app keeps the code, total and discount, and shows its instructions again", async () => {
    const { code } = await held({ promoCode: "SAVE20" });
    expect((await go(code, "paypal")).to).toMatch(new RegExp(`/checkout/pay/${code}$`));
    const x = await row(code);
    expect([x.paymentMethod, x.totalCents, x.discountCents, x.paymentStatus]).toEqual(["paypal", 53000, 2000, "pending"]);
    expect(siteStatus(x)?.label).toBe("Payment to confirm");
    expect((await go(code, "venmo")).to).toBe(`/checkout/pay/${code}`);
    expect((await go(code, "blitz")).to).toBe(`/checkout/pay/${code}`);
    expect((await row(code)).paymentMethod).toBe("paypal");
  });

  test("a card page that opens after the buyer chose an app is not used", async () => {
    const { code } = await held();
    card = async () => { await go(code, "paypal"); return opened("bz-late"); };
    const r = await go(code, "blitz");
    expect(r.to).toBeUndefined();
    expect(r.r!.error).toContain("already open");
    const x = await row(code);
    expect([x.paymentMethod, x.blitzOrderId]).toEqual(["paypal", null]);
  });

  test("only PayPal and Venmo, only unpaid orders, only real codes", async () => {
    const { code } = await held();
    for (const c of ["cashapp", "zelle", "stripe", "", "__proto__"]) expect((await go(code, c)).r).toMatchObject({ ok: false, held: { orderCode: code } });
    for (const paymentStatus of ["paid", "cancelled", "refunded"] as const) {
      await db.update(s.orders).set({ paymentStatus }).where(eq(s.orders.orderCode, code));
      for (const c of ["paypal", "blitz"]) expect((await go(code, c)).r!.held).toBeUndefined();
      expect((await row(code)).paymentStatus).toBe(paymentStatus);
    }
    for (const c of ["", "ACC-NOPE00", "x".repeat(5000)]) expect((await go(c, "paypal")).r).toMatchObject({ ok: false });
  });
});

describe("the card is switched off for now", () => {
  const flip = (enabled: boolean) => saveBlitzSettings({ processor: "STRIPE", enabled, updatedBy: "test" });
  afterEach(async () => { await flip(true); });

  test("the key stays saved, and the shop says paused instead of off", async () => {
    await flip(false);
    expect([await cardState(), await blitzLive()]).toEqual(["paused", false]);
    expect(await blitzConfig()).not.toBeNull();
    expect(paymentCopy("paused").faq).toMatch(/PayPal or Venmo.*Card payments are paused for now/);
    expect(paymentCopy("off").faq).not.toMatch(/card/i);
    await flip(true);
    expect(await cardState()).toBe("on");
  });

  test("new orders go to PayPal or Venmo only, never to the card and never marked paid", async () => {
    await flip(false);
    keys = [];
    for (const method of ["paypal", "venmo"]) {
      const email = `off-${method}@example.test`;
      const code = (await start(email, { method })).to!.split("/").pop()!;
      expect(await row(code)).toMatchObject({ paymentMethod: method, paymentStatus: "pending", paidAt: null, etaHours: 24 });
    }
    const before = (await all()).length;
    expect((await start("off-stale@example.test", { method: "blitz" })).r!.error).toMatch(/paused.*Reload this page/);
    expect((await start("off-cash@example.test", { method: "cashapp" })).r!.ok).toBe(false);
    expect(await all()).toHaveLength(before);
    expect(keys).toEqual([]);
  });

  test("a saved order can't go back to the card, and still takes an app without a second order", async () => {
    const { code } = await held();
    await flip(false);
    keys = [];
    const r = (await go(code, "blitz")).r!;
    expect(r).toMatchObject({ error: expect.stringContaining("paused"), held: { orderCode: code, card: false } });
    expect(keys).toEqual([]);
    const before = (await all()).length;
    expect((await go(code, "venmo")).to).toContain(code);
    expect(await all()).toHaveLength(before);
    expect((await row(code)).paymentStatus).toBe("pending");
  });

  test("a card page opened before the switch is still checked, recorded once, and offers no second way to pay", async () => {
    card = () => opened("bz-before-off");
    await start("off-open@example.test");
    const code = (await all()).find((o) => o.blitzOrderId === "bz-before-off")!.orderCode;
    await flip(false);
    expect((await go(code, "paypal")).r!.error).toContain("already open");
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ status: "PAID", amountMinorUnits: 55000, currency: "USD" }), { status: 200 }));
    try {
      await sweepBlitzOrders();
      await sweepBlitzOrders();
    } finally {
      vi.stubGlobal("fetch", real);
    }
    const o = await row(code);
    expect(o.paymentStatus).toBe("paid");
    expect(await db.select().from(s.payments).where(eq(s.payments.orderId, o.id))).toHaveLength(1);
  });
});

describe("pressing Buy again", () => {
  test("after a refresh goes on with the same order", async () => {
    const { email, code } = await held();
    const before = (await all()).length;
    h.pushes = [];
    expect((await start(email)).r!.held!.orderCode).toBe(code);
    expect(h.pushes).toEqual([]);
    card = () => opened("bz-again");
    expect((await start(email)).to).toBe("https://card.example.test/bz-again");
    expect(await all()).toHaveLength(before);
    // That one has its card page, so a further purchase is a new order.
    card = () => opened("bz-new");
    expect((await start(email)).to).toContain("bz-new");
    expect(await all()).toHaveLength(before + 1);
  });

  test("a different quantity, code or buyer, or an old attempt, is its own order", async () => {
    const { email, code } = await held();
    const codes = [code, (await start(email, { quantity: 2 })).r!.held!.orderCode, (await start(email, { promoCode: "SAVE20" })).r!.held!.orderCode, (await start("cf-else@example.test")).r!.held!.orderCode];
    expect(new Set(codes).size).toBe(4);
    await db.update(s.orders).set({ createdAt: new Date(Date.now() - 3 * 3600_000) }).where(eq(s.orders.orderCode, code));
    expect((await start(email)).r!.held!.orderCode).not.toBe(code);
  });
});

test("when the card page opens, nothing about checkout changes", async () => {
  card = () => opened("bz-ok");
  expect((await start("cf-ok@example.test")).to).toBe("https://card.example.test/bz-ok");
  expect(keys[0]).toMatch(/a55000$/);
  expect(alerts()).toEqual([]);
});
