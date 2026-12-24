import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The real checkout action and the real paid step, on an in-memory database
// with made-up people. The payment provider and every message are pretend.
const h = vi.hoisted(() => ({ db: null as unknown as Database, session: null as null | { user: { id: string; email: string } }, cookie: "" }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/payments/blitz", () => ({ blitzLive: async () => true, cardState: async () => "on" }));
vi.mock("@/lib/promo-status", () => ({ activePromoCodes: async () => ({}) }));
vi.mock("@/lib/payments/provider", () => ({ getProvider: () => ({ initiate: async (o: { id: string }) => ({ redirectUrl: `/paid/${o.id}` }) }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => (h.cookie ? { value: h.cookie } : undefined) }) }));
vi.mock("next/navigation", () => ({
  redirect: (u: string) => {
    throw new Error(`REDIRECT ${u}`);
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { startCheckout } from "@/actions/checkout";
import { markOrderPaid } from "@/lib/payments/mark-paid";

let db: Database;
let partnerId: string, coachId: string, affiliateId: string, otherId: string;
const user: Record<string, { id: string; email: string }> = {};

/** Buy through the real form action, then pay. Returns the order and any commissions written for it. */
async function buy(who: string, quantity: number, opts: { code?: string; cookie?: string; ref?: string; guest?: boolean } = {}) {
  h.session = opts.guest ? null : { user: user[who] };
  h.cookie = opts.cookie ?? "";
  const fd = new FormData();
  fd.set("productSlug", "wc-p");
  fd.set("quantity", String(quantity));
  fd.set("email", user[who].email);
  fd.set("method", "blitz");
  fd.set("agreeTerms", "on");
  if (opts.code) fd.set("referralCode", opts.code);
  if (opts.ref) fd.set("ref", opts.ref);
  const err = await startCheckout(null, fd).then((r) => new Error(JSON.stringify(r)), (e: Error) => e);
  const id = /REDIRECT \/paid\/(.+)/.exec(err.message)?.[1];
  if (!id) throw err;
  await markOrderPaid(id, { method: "blitz" });
  const order = (await db.query.orders.findFirst({ where: eq(s.orders.id, id) }))!;
  return {
    order,
    affiliate: await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, id)),
    referral: await db.select().from(s.commissions).where(eq(s.commissions.orderId, id)),
  };
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  for (const n of ["partner", "coach", "affiliate", "shopper"]) {
    const [u] = await db.insert(s.users).values({ email: `wc-${n}@example.test`, role: n === "partner" || n === "coach" ? "partner" : "customer" }).returning();
    user[n] = { id: u.id, email: u.email };
  }
  const [p] = await db
    .insert(s.products)
    .values({ slug: "wc-p", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  const [pa] = await db.insert(s.partners).values({ userId: user.partner.id, businessName: "Pilot Org", status: "approved", commissionRateBps: 1000, referralCode: "PILOT" }).returning();
  const [co] = await db.insert(s.partners).values({ userId: user.coach.id, businessName: "Coach Org", status: "approved", commissionRateBps: 1000, referralCode: "COACH" }).returning();
  partnerId = pa.id;
  coachId = co.id;
  await db.insert(s.partnerPricingRules).values({ partnerId, productId: p.id, minQty: 5, unitPriceCents: 30000 });
  const [af] = await db.insert(s.affiliates).values({ userId: user.affiliate.id, code: "AFFY", status: "active" } as never).returning();
  affiliateId = af.id;
  const [ot] = await db.insert(s.affiliates).values({ userId: user.coach.id, code: "OTHR", status: "active" } as never).returning();
  otherId = ot.id;
  await db.insert(s.affiliates).values({ userId: user.partner.id, code: "GONE", status: "suspended" } as never);
}, 60_000);

beforeEach(() => {
  h.session = null;
  h.cookie = "";
});

describe("D: no commission on wholesale partner prices", () => {
  test.each([
    ["an affiliate's code typed at checkout", { code: "AFFY" }],
    ["an affiliate's link opened earlier", { cookie: "AFFY" }],
    ["another partner's code", { code: "COACH" }],
    ["their own code", { code: "PILOT" }],
    ["another partner's ?ref= link", { ref: "COACH-ID" }],
    ["an affiliate's code without signing in", { code: "AFFY", guest: true }],
    ["no code", {}],
  ])("partner buys at the partner price with %s", async (_n, o) => {
    const opts = "ref" in o ? { ref: coachId } : o;
    const r = await buy("partner", 5, opts);
    expect(r.order).toMatchObject({ unitPriceCents: 30000, totalCents: 150000, source: "partner", partnerId, affiliateId: null, referralCode: null, paymentStatus: "paid" });
    expect(r.affiliate).toEqual([]);
    expect(r.referral).toEqual([]);
  });
});

describe("D: retail commissions are unchanged", () => {
  test.each([
    ["typed code", { code: "AFFY" }],
    ["link", { cookie: "AFFY" }],
  ])("a shopper with an affiliate's %s still earns that affiliate the flat amount per account", async (_n, o) => {
    const r = await buy("shopper", 2, o);
    expect(r.order).toMatchObject({ unitPriceCents: 50000, source: "referral", affiliateId, partnerId: null, referralCode: "AFFY" });
    expect(r.affiliate).toHaveLength(1);
    expect(r.affiliate[0].status).toBe("pending");
    const one = await buy("shopper", 1, o);
    expect(r.affiliate[0].amountCents).toBe(2 * one.affiliate[0].amountCents);
    expect(one.affiliate[0].amountCents).toBeGreaterThan(0);
  });

  test("a shopper with a partner's code or link still earns that partner their percentage", async () => {
    for (const o of [{ code: "COACH" }, { ref: coachId }]) {
      const r = await buy("shopper", 1, o);
      expect(r.order).toMatchObject({ source: "referral", partnerId: coachId, affiliateId: null });
      expect(r.referral.map((c) => c.amountCents)).toEqual([5000]);
      expect(r.affiliate).toEqual([]);
    }
  });

  test("nobody earns from their own code", async () => {
    expect((await buy("affiliate", 1, { code: "AFFY" })).affiliate).toEqual([]);
    expect((await buy("coach", 1, { code: "COACH" })).referral).toEqual([]);
  });

  test("a partner paying the retail price (too few for a partner price) still credits the affiliate, as before", async () => {
    const r = await buy("partner", 1, { code: "AFFY" });
    expect(r.order).toMatchObject({ unitPriceCents: 50000, affiliateId });
    expect(r.affiliate).toHaveLength(1);
    // The partner stays on the order as its buyer. One sale never pays two commissions.
    expect(r.order.partnerId).toBe(partnerId);
    expect(r.referral).toEqual([]);
    await markOrderPaid(r.order.id, { method: "blitz" });
    expect(await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, r.order.id))).toHaveLength(1);
    expect(await db.select().from(s.commissions).where(eq(s.commissions.orderId, r.order.id))).toEqual([]);
  });

  test("a code that can't be credited leaves the saved link its sale, once", async () => {
    // A typo, a promo code in the wrong box, and a switched off affiliate.
    for (const code of ["TYPO", "SAVE20", "GONE"]) {
      const r = await buy("shopper", 1, { code, cookie: "AFFY" });
      expect([code, r.order.source, r.order.affiliateId, r.order.referralCode]).toEqual([code, "referral", affiliateId, "AFFY"]);
      expect(r.affiliate).toHaveLength(1);
      expect(r.referral).toEqual([]);
      expect(r.order.discountCents).toBe(0);
    }
  });

  test("a good code typed at checkout still wins over the saved link", async () => {
    const other = await buy("shopper", 1, { code: "OTHR", cookie: "AFFY" });
    expect(other.order).toMatchObject({ referralCode: "OTHR", affiliateId: otherId });
    const coach = await buy("shopper", 1, { code: "COACH", cookie: "AFFY" });
    expect(coach.order).toMatchObject({ partnerId: coachId, affiliateId: null });
    expect([coach.affiliate.length, coach.referral.length]).toEqual([0, 1]);
  });

  test("a bad code with a bad or missing link credits nobody", async () => {
    for (const cookie of ["", "GONE", "NOBODY"]) expect((await buy("shopper", 1, { code: "TYPO", cookie })).order).toMatchObject({ source: "retail", affiliateId: null, partnerId: null, referralCode: null });
  });

  test("a wholesale order with a bad code and a good link still pays nobody", async () => {
    const r = await buy("partner", 5, { code: "TYPO", cookie: "AFFY" });
    expect(r.order).toMatchObject({ source: "partner", affiliateId: null });
    expect([r.affiliate, r.referral]).toEqual([[], []]);
  });

  test("records written earlier are left exactly as they were", async () => {
    const before = JSON.stringify([await db.select().from(s.affiliateCommissions).orderBy(s.affiliateCommissions.id), await db.select().from(s.commissions).orderBy(s.commissions.id)]);
    await buy("partner", 5, { code: "AFFY" });
    expect(JSON.stringify([await db.select().from(s.affiliateCommissions).orderBy(s.affiliateCommissions.id), await db.select().from(s.commissions).orderBy(s.commissions.id)])).toBe(before);
  });
});
