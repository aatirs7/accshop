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
vi.mock("@/lib/payments/blitz", () => ({ blitzLive: async () => true }));
vi.mock("@/lib/payments/provider", () => ({ OrderMovedError: class extends Error {}, getProvider: () => ({ initiate: async (o: { id: string }) => { await h.db.update(s.orders).set({ blitzOrderId: `bz-${o.id}` }).where(eq(s.orders.id, o.id)); return { redirectUrl: `/card/${o.id}` }; } }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));

import { saveDeliveryWindow } from "@/actions/admin/delivery-window";
import { startCheckout } from "@/actions/checkout";
import ProductPage from "@/app/(marketing)/accounts/[slug]/page";
import CheckoutPage from "@/app/checkout/[slug]/page";
import SuccessPage from "@/app/checkout/success/page";
import { canTake, getDelivery, orderWindow, recentDeliveries, unitsWaiting, windowText } from "@/lib/delivery-window";
import { FAQS, withDeliveryAnswer } from "@/lib/faq";
import { paymentCopy } from "@/lib/payments/copy";

let db: Database;
const form = (o: Record<string, string | number>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, String(v)); return f; };
const set = (minDays: number, maxDays: number, capacity: number | "" = "", accepting = "yes") => saveDeliveryWindow(form({ minDays, maxDays, capacity, accepting }));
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
});

describe("what buyers see", () => {
  test("no ready stock still sells, with the estimate and no stock talk anywhere", async () => {
    expect(await db.select().from(s.stockAccounts)).toEqual([]);
    for (const page of [await product(), await checkout()]) {
      expect(page).toContain("1 to 5 days");
      expect(page).not.toMatch(/in stock|low stock|few left|sold out|extremely low|1-5 ?h/i);
    }
    expect(await product()).toContain("Available to order");
    expect(await buy()).toMatchObject({ ok: true });
  });

  test("the same estimate stays on the order when the owner changes it later", async () => {
    await set(2, 4);
    const r = (await buy()) as { id: string };
    await set(9, 12);
    const o = (await db.query.orders.findFirst({ where: eq(s.orders.id, r.id) }))!;
    expect(orderWindow(o)).toEqual({ minDays: 2, maxDays: 4 });
    expect(await html(SuccessPage({ searchParams: Promise.resolve({ oc: o.orderCode }) }))).toContain("2 to 4 days after payment");
    expect(await product()).toContain("9 to 12 days");
    await db.update(s.orders).set({ etaMinDays: null, etaMaxDays: null });
    expect(await html(SuccessPage({ searchParams: Promise.resolve({ oc: o.orderCode }) }))).not.toContain("Estimated delivery");
  });

  test("answers and payment copy carry no old promise", () => {
    const faq = FAQS.find((f) => f.question === "How fast is delivery?")!;
    expect(withDeliveryAnswer(faq, "2 to 4 days").answer).toContain("2 to 4 days");
    const all = JSON.stringify([FAQS, paymentCopy(true), paymentCopy(false)]) + ["src/app/(marketing)/page.tsx", "src/components/marketing/trust-icons.tsx", "src/components/marketing/product-buy-box.tsx"].map((f) => readFileSync(f, "utf8")).join();
    expect(all).not.toMatch(/1-5 ?h|24\/7|low stock|few left/i);
  });
});

describe("capacity", () => {
  test("buyers at the same moment can't pass the limit together", async () => {
    await set(1, 5, 3);
    const r = await Promise.all(Array.from({ length: 6 }, () => buy()));
    expect(r.filter((x) => x.ok)).toHaveLength(3);
    expect(r.filter((x) => !x.ok).every((x) => "full" in x && x.full && /Nothing was charged/.test(x.error))).toBe(true);
    expect(await db.select().from(s.orders)).toHaveLength(3);
    expect(await product()).toContain("Not taking new orders right now");
    expect(await checkout()).toContain("Tell me when I can order");
  });

  test("quantity counts, old card checkouts let go of their place, app payments and undelivered orders keep it", async () => {
    await set(1, 5, 5);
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
    await set(1, 5, "", "no");
    expect(await buy()).toMatchObject({ ok: false, full: true });
    expect(await db.select().from(s.orders)).toEqual([]);
  });
});

test("only the owner sets it, and only to sensible numbers", async () => {
  for (const bad of [[5, 1], [-1, 3], [1, 90], [1.5, 3]] as const) expect(await set(bad[0], bad[1])).toMatchObject({ ok: false });
  expect(await getDelivery(db)).toEqual({ minDays: 1, maxDays: 5, accepting: true, capacity: null });
  h.admin = false;
  await expect(set(1, 2)).rejects.toThrow("FORBIDDEN");
});

test("the owner's record uses real dates only", async () => {
  expect(await recentDeliveries(db)).toBeNull();
  for (const d of [1, 2, 9]) { const r = (await buy()) as { id: string }; await db.update(s.orders).set({ paymentStatus: "paid", paidAt: new Date(2026, 10, 1), deliveredAt: new Date(2026, 10, 1 + d) }).where(eq(s.orders.id, r.id)); }
  expect(await recentDeliveries(db)).toMatchObject({ n: 3, medianDays: 2, slowestDays: 9 });
});
