import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The real checkout and pages on an in-memory database. Nothing is sent or charged.
const h = vi.hoisted(() => ({ db: null as unknown as Database, admin: true }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("@/lib/auth-helpers", () => ({ requireAdmin: async () => { if (!h.admin) throw new Error("FORBIDDEN"); return { id: "dw-admin" }; } }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/promo-status", () => ({ activePromoCodes: async () => ({}) }));
vi.mock("@/lib/payments/blitz", () => ({ blitzLive: async () => true, cardState: async () => "on" }));
vi.mock("@/lib/payments/provider", () => ({ OrderMovedError: class extends Error {}, getProvider: () => ({ initiate: async (o: { id: string }) => { await h.db.update(s.orders).set({ blitzOrderId: `bz-${o.id}` }).where(eq(s.orders.id, o.id)); return { redirectUrl: `/card/${o.id}` }; } }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));

import { saveDeliveryWindow } from "@/actions/admin/delivery-window";
import { startCheckout } from "@/actions/checkout";
import ProductPage from "@/app/(marketing)/accounts/[slug]/page";
import CheckoutPage from "@/app/checkout/[slug]/page";
import SuccessPage from "@/app/checkout/success/page";
import { canTake, dueAt, etaText, getDelivery, orderWindow, recentDeliveries, targetText, unitsWaiting, windowText } from "@/lib/delivery-window";
import { FAQS, withDeliveryAnswer } from "@/lib/faq";
import { paymentCopy } from "@/lib/payments/copy";

let db: Database;
const form = (o: Record<string, string | number>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, String(v)); return f; };
const set = (maxHours: number, capacity: number | "" = "", accepting = "yes", target: [number, number] = [1, 5]) => saveDeliveryWindow(form({ maxHours, targetMinHours: target[0], targetMaxHours: target[1], capacity, accepting }));
let n = 0;
const buy = async (quantity = 1) => startCheckout(null, form({ productSlug: "dw-p", quantity, email: `dw-${++n}@example.test`, method: "blitz", agreeTerms: "on" })).then((r) => r, (e: Error) => ({ ok: true as const, id: /\/card\/(.+)/.exec(e.message)![1] }));
const html = async (p: Promise<React.ReactElement>) => renderToStaticMarkup(await p);
const product = () => html(ProductPage({ params: Promise.resolve({ slug: "dw-p" }) }));
const checkout = () => html(CheckoutPage({ params: Promise.resolve({ slug: "dw-p" }), searchParams: Promise.resolve({}) }));

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  await db.insert(s.users).values({ id: "dw-admin", email: "dw-admin@example.test", role: "admin" });
  await db.insert(s.products).values({ slug: "dw-p", name: "Sample Account", tierLabel: "S", followerMin: 100000, retailPriceCents: 55000, costCents: 18000, stockLabel: "extremely_low" } as never);
}, 120_000);
beforeEach(async () => { h.admin = true; await db.delete(s.orders); await db.delete(s.deliverySettings); });

test("the wording of a window", () => {
  expect([[1, 5], [0, 3], [2, 2], [0, 1], [1, 1]].map(([minDays, maxDays]) => windowText({ minDays, maxDays }))).toEqual(["1 to 5 days", "within 3 days", "about 2 days", "within 1 day", "within 1 day"]);
  expect([etaText({ minDays: 1, maxDays: 5 }), etaText({ minDays: 0, maxDays: 1, hours: 24 }), etaText({ minDays: 0, maxDays: 1, hours: 1 })]).toEqual(["1 to 5 days after payment", "within 24 hours of payment", "within 1 hour of payment"]);
  expect([targetText({ targetMinHours: 1, targetMaxHours: 5 }), targetText({ targetMinHours: 5, targetMaxHours: 5 })]).toEqual(["1 to 5 hours", "about 5 hours"]);
});

test("when an order is due follows its own promise, and none is invented", () => {
  const paidAt = new Date("2026-12-24T12:00:00Z");
  expect(dueAt({ paidAt, etaMinDays: 0, etaMaxDays: 1, etaHours: 24 })).toEqual(new Date("2026-12-25T12:00:00Z"));
  expect(dueAt({ paidAt, etaMinDays: 1, etaMaxDays: 5, etaHours: null })).toEqual(new Date("2026-12-29T12:00:00Z"));
  expect(dueAt({ paidAt, etaMinDays: null, etaMaxDays: null, etaHours: null })).toBeNull();
  expect(dueAt({ paidAt: null, etaMinDays: 0, etaMaxDays: 1, etaHours: 24 })).toBeNull();
});

describe("what buyers see", () => {
  test("no ready stock still sells, with the estimate and no stock talk anywhere", async () => {
    expect(await db.select().from(s.stockAccounts)).toEqual([]);
    for (const page of [await product(), await checkout()]) {
      expect(page).toContain("within 24 hours of payment");
      expect(page).toMatch(/Our usual target: 1 to 5 hours/);
      expect(page).not.toMatch(/1 to 5 days|after payment/);
      expect(page).not.toMatch(/in stock|low stock|few left|sold out|extremely low/i);
    }
    expect(await product()).toContain("Available to order");
    expect(await buy()).toMatchObject({ ok: true });
  });

  test("the same estimate stays on the order when the owner changes it later", async () => {
    await set(24);
    const r = (await buy()) as { id: string };
    await set(48, "", "yes", [2, 9]);
    const o = (await db.query.orders.findFirst({ where: eq(s.orders.id, r.id) }))!;
    expect(orderWindow(o)).toEqual({ minDays: 0, maxDays: 1, hours: 24 });
    const status = () => html(SuccessPage({ searchParams: Promise.resolve({ oc: o.orderCode }) }));
    expect(await status()).toContain("within 24 hours of payment");
    // A payment from an app is confirmed by hand, and the page says the time starts there.
    await db.update(s.orders).set({ paymentMethod: "paypal" });
    expect(await status()).toContain("The time starts when we confirm your payment.");
    await db.update(s.orders).set({ paymentStatus: "paid", paidAt: new Date() });
    expect(await status()).not.toContain("The time starts");
    expect(await product()).toMatch(/within 48 hours of payment. Our usual target: 2 to 9 hours/);
    // An order placed while the promise was in days keeps its days.
    await db.update(s.orders).set({ etaMinDays: 1, etaMaxDays: 5, etaHours: null });
    expect(await status()).toContain("1 to 5 days after payment");
    expect(await status()).not.toContain("24 hours");
    await db.update(s.orders).set({ etaMinDays: null, etaMaxDays: null });
    expect(await html(SuccessPage({ searchParams: Promise.resolve({ oc: o.orderCode }) }))).not.toContain("Estimated delivery");
  });

  test("answers and payment copy carry no old promise", () => {
    const faq = FAQS.find((f) => f.question === "How fast is delivery?")!;
    expect(withDeliveryAnswer(faq, "within 24 hours of payment", "1 to 5 hours").answer).toMatch(/within 24 hours of payment. Our usual target: 1 to 5 hours, which is a target and not a guarantee/);
    const all = JSON.stringify([FAQS, paymentCopy("on"), paymentCopy("paused"), paymentCopy("off")]) + ["src/app/(marketing)/page.tsx", "src/components/marketing/trust-icons.tsx", "src/components/marketing/product-buy-box.tsx"].map((f) => readFileSync(f, "utf8")).join();
    expect(all).not.toMatch(/1-5 ?h|24\/7|low stock|few left/i);
  });
});

describe("capacity", () => {
  test("buyers at the same moment can't pass the limit together", async () => {
    await set(24, 3);
    const r = await Promise.all(Array.from({ length: 6 }, () => buy()));
    expect(r.filter((x) => x.ok)).toHaveLength(3);
    expect(r.filter((x) => !x.ok).every((x) => "full" in x && x.full && /Nothing was charged/.test(x.error))).toBe(true);
    expect(await db.select().from(s.orders)).toHaveLength(3);
    expect(await product()).toContain("Not taking new orders right now");
    expect(await checkout()).toContain("Tell me when I can order");
  });

  test("quantity counts, old card checkouts let go of their place, app payments and undelivered orders keep it", async () => {
    await set(24, 5);
    expect((await buy(6)).ok).toBe(false);
    const a = (await buy(4)) as { id: string };
    expect(await canTake(db, 2)).toBe(false);
    const age = (v: object) => db.update(s.orders).set({ createdAt: new Date(Date.now() - 3 * 3600_000), ...v }).where(eq(s.orders.id, a.id));
    await age({});
    expect(await canTake(db, 5)).toBe(true);
    await age({ paymentMethod: "paypal" });
    expect(await canTake(db, 2)).toBe(false);
    await age({ paymentStatus: "paid", paidAt: new Date() });
    expect(await unitsWaiting(db)).toBe(4);
    expect(await canTake(db, 2)).toBe(false);
    await age({ paymentStatus: "paid", fulfillmentStatus: "delivered", deliveredAt: new Date() });
    expect(await canTake(db, 5)).toBe(true);
  });

  test("orders switched off take none", async () => {
    await set(24, "", "no");
    expect(await buy()).toMatchObject({ ok: false, full: true });
    expect(await db.select().from(s.orders)).toEqual([]);
  });
});

test("only the owner sets it, and only to sensible numbers", async () => {
  for (const [max, a, b] of [[24, 5, 1], [4, 1, 5], [0, 1, 1], [24, 0, 5], [999, 1, 5], [1.5, 1, 1]]) expect(await set(max, "", "yes", [a, b])).toMatchObject({ ok: false });
  expect(await getDelivery(db)).toEqual({ minDays: 0, maxDays: 1, hours: 24, targetMinHours: 1, targetMaxHours: 5, accepting: true, capacity: null });
  h.admin = false;
  await expect(set(24)).rejects.toThrow("FORBIDDEN");
});

test("the owner's record uses real dates only", async () => {
  expect(await recentDeliveries(db)).toBeNull();
  for (const hours of [3, 20, 121]) { const r = (await buy()) as { id: string }; await db.update(s.orders).set({ paymentStatus: "paid", paidAt: new Date("2026-11-10T00:00:00Z"), deliveredAt: new Date(Date.parse("2026-11-10T00:00:00Z") + hours * 3_600_000) }).where(eq(s.orders.id, r.id)); }
  expect(await recentDeliveries(db)).toMatchObject({ n: 3, medianHours: 20, slowestHours: 121 });
});
