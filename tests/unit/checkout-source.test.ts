import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// "How did you hear about us?" through the real checkout and paid step, on an
// in-memory database with made-up people. Nothing is sent or charged.
const h = vi.hoisted(() => ({
  db: null as unknown as Database,
  session: null as null | { user: { id: string; email: string; role?: string } },
  cookies: {} as Record<string, string>,
  payFails: false,
}));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/payments/blitz", () => ({ blitzLive: async () => true }));
vi.mock("@/lib/promo-status", () => ({ activePromoCodes: async () => ({}) }));
vi.mock("@/lib/payments/provider", () => ({
  OrderMovedError: class extends Error {},
  getProvider: () => ({
    initiate: async (o: { id: string }) => {
      if (h.payFails) throw new Error("made-up outage");
      // As the real one does: the order now has its card page.
      await h.db.update(s.orders).set({ blitzOrderId: `bz-${o.id}` }).where(eq(s.orders.id, o.id));
      return { redirectUrl: `/paid/${o.id}` };
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (h.cookies[n] ? { value: h.cookies[n] } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { startCheckout } from "@/actions/checkout";
import { deleteSiteOrder, moveOrderToBulk } from "@/actions/admin/order-edits";
import { addBulkSale } from "@/actions/admin/bulk-sales";
import { addManualOrder } from "@/actions/admin/manual-orders";
import { updateSaleSource } from "@/actions/admin/sources";
import CheckoutPage from "@/app/checkout/[slug]/page";
import { asidFeedWithSources } from "@/lib/feeds/asid";
import { newOrders } from "@/lib/finance/reports";
import { markOrderPaid } from "@/lib/payments/mark-paid";
import { CHANNELS, HEARD_FROM, PLATFORMS, heardFrom } from "@/lib/sources/constants";
import { heardAnswers, saleFacts } from "@/lib/sources/report";
import { sourceAtCheckout } from "@/lib/sources/store";
import { SRC_COOKIE, writeTouches, type Touch } from "@/lib/sources/touch";
import { createWholesaleOrder, type Deps } from "@/lib/wholesale/store";

let db: Database;
let coachId: string, partnerId: string, productId: string;
const user: Record<string, { id: string; email: string; role?: string }> = {};
const LIVE = "live-7k3mq9";
const at = () => Math.floor(Date.now() / 1000) - 60;
const seen = (first: Touch, last = first) => ({ [SRC_COOKIE]: writeTouches({ first, last }) });
const live = () => seen({ kind: "tag", tag: LIVE, at: at() });
const direct = () => seen({ kind: "direct", at: at() });
const form = (o: Record<string, string | number>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, String(v));
  return fd;
};

type Opts = { heard?: string; cookies?: Record<string, string>; code?: string; ref?: string; pay?: boolean };
async function send(who: string, quantity: number, o: Opts) {
  h.session = { user: user[who] };
  h.cookies = o.cookies ?? {};
  const fd = form({ productSlug: "cs-p", quantity, email: user[who].email, method: "blitz", agreeTerms: "on", ...(o.code ? { referralCode: o.code } : {}), ...(o.ref ? { ref: o.ref } : {}), ...(o.heard !== undefined ? { heardFrom: o.heard } : {}) });
  return startCheckout(null, fd).then((r) => r, (e: Error) => e);
}
async function buy(who: string, quantity = 1, o: Opts = {}) {
  const r = await send(who, quantity, o);
  const id = r instanceof Error ? /REDIRECT \/paid\/(.+)/.exec(r.message)?.[1] : null;
  if (!id) throw r;
  if (o.pay !== false) await markOrderPaid(id, { method: "blitz" });
  return (await db.query.orders.findFirst({ where: eq(s.orders.id, id) }))!;
}
const sourceOf = async (id: string) => (await db.select().from(s.saleSources).where(eq(s.saleSources.orderId, id)))[0];
const short = async (id: string) => {
  const r = await sourceOf(id);
  return [r.lastChannel, r.lastPlatform, r.knownBy, r.heardFrom];
};
const deps: Deps = {
  appUrl: "http://localhost",
  provider: { createCheckout: async () => ({ url: "https://pay.example.test/x", orderId: "bz-1", processor: "STRIPE", idempotencyKey: "k1" }), getStatus: async () => ({ status: "OPEN", amountMinorUnits: 0, currency: "USD" }) },
};

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  for (const k of ["admin", "partner", "coach", "affiliate", "shopper", "repeat", "mover"]) {
    const [u] = await db.insert(s.users).values({ email: `cs-${k}@example.test`, role: k === "admin" ? "admin" : k === "partner" || k === "coach" ? "partner" : "customer" }).returning();
    user[k] = { id: u.id, email: u.email, role: u.role };
  }
  const [p] = await db.insert(s.products).values({ slug: "cs-p", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  productId = p.id;
  const org = async (who: string, code: string) => (await db.insert(s.partners).values({ userId: user[who].id, businessName: `${code} Org`, status: "approved", commissionRateBps: 1000, referralCode: code }).returning())[0].id;
  partnerId = await org("partner", "CSPILOT");
  coachId = await org("coach", "CSCOACH");
  await db.insert(s.partnerPricingRules).values({ partnerId, productId, minQty: 5, unitPriceCents: 30000 });
  await db.insert(s.affiliates).values({ userId: user.affiliate.id, code: "CSAFF", status: "active" } as never);
  await db.insert(s.sourceTags).values({ tag: LIVE, label: "Made-up LIVE", channel: "live", platform: "tiktok" });
}, 120_000);
beforeEach(() => {
  h.payFails = false;
  h.cookies = {};
});

describe("the list", () => {
  test("is short, and every answer is a source the reports already have", async () => {
    expect(HEARD_FROM.length).toBeLessThanOrEqual(6);
    for (const x of HEARD_FROM) {
      expect(CHANNELS).toContain(x.channel);
      if (x.platform) expect(PLATFORMS).toContain(x.platform);
    }
    // The database accepts exactly this list.
    const o = await buy("shopper");
    for (const x of HEARD_FROM) await db.update(s.saleSources).set({ heardFrom: x.key }).where(eq(s.saleSources.orderId, o.id));
    await expect(db.update(s.saleSources).set({ heardFrom: "nope" }).where(eq(s.saleSources.orderId, o.id))).rejects.toThrow();
  });
});

describe("the answer is the source only when nothing better is known", () => {
  test.each(HEARD_FROM.map((x) => [x.key, x.channel, x.platform] as const))("unknown visit, %s", async (heard, channel, platform) => {
    const o = await buy("shopper", 1, { heard });
    expect(await short(o.id)).toEqual([channel, platform, "buyer_said", heard]);
    // No moment was seen, so no first touch is made up.
    expect(await sourceOf(o.id)).toMatchObject({ firstChannel: null, lastAt: null, lastTag: null });
  });

  test("a direct visit says nothing about where they heard of us, so the answer counts and the visit stays as first seen", async () => {
    const o = await buy("shopper", 1, { cookies: direct(), heard: "friend" });
    expect(await short(o.id)).toEqual(["referral", null, "buyer_said", "friend"]);
    expect((await sourceOf(o.id)).firstChannel).toBe("website");
    expect(await short((await buy("shopper", 1, { cookies: direct() })).id)).toEqual(["website", "website", "shop_record", null]);
  });

  test("a tracked link, a typed code, a code from a link and a partner's link all win, with the answer kept beside them", async () => {
    const ref = () => seen({ kind: "ref", at: at() });
    const cases: [Opts, unknown[]][] = [
      [{ cookies: live() }, ["live", "tiktok", "tracked_link"]],
      [{ cookies: seen({ kind: "tag", tag: LIVE, at: at() }, { kind: "tag", tag: "live-nope99", at: at() }) }, ["live", "tiktok", "tracked_link"]],
      [{ cookies: seen({ kind: "tag", tag: LIVE, at: at() }, { kind: "unknown", at: at() }) }, ["unknown", null, "unknown"]],
      [{ code: "CSAFF" }, ["referral", null, "buyer_said"]],
      [{ cookies: { ...ref(), acc_aff: "CSAFF" } }, ["referral", null, "tracked_link"]],
      [{ cookies: { acc_ref: coachId } }, ["referral", null, "tracked_link"]],
      [{ ref: coachId }, ["referral", null, "tracked_link"]],
    ];
    for (const [o, want] of cases) {
      expect(await short((await buy("shopper", 1, { ...o, heard: "instagram" })).id)).toEqual([...want, "instagram"]);
      expect(await short((await buy("shopper", 1, o)).id)).toEqual([...want, null]);
    }
  });

  test("when the links could not be looked up, the answer is kept but not counted", async () => {
    const noise = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { select: () => { throw new Error("made-up"); } } as unknown as Database;
    const r = await sourceAtCheckout(broken, { cookie: live()[SRC_COOKIE], referred: false, codeTyped: false, partnerPrice: false, heard: heardFrom("friend") });
    expect(r).toMatchObject({ last: { channel: "unknown" }, heard: "friend" });
    noise.mockRestore();
  });
});

describe("never in the way", () => {
  test("no answer, an empty one and anything made up all check out the same and save no answer", async () => {
    for (const heard of [undefined, "", "TIKTOK_LIVE", "live", "__proto__", "'; drop table orders; --", "x".repeat(20_000)]) {
      const o = await buy("shopper", 1, { heard });
      expect(o.paymentStatus).toBe("paid");
      expect(await short(o.id)).toEqual(["unknown", null, "unknown", null]);
      // A bad value must not cost the sale its real source either.
      expect(await short((await buy("shopper", 1, { heard, cookies: live() })).id)).toEqual(["live", "tiktok", "tracked_link", null]);
    }
    h.session = { user: user.shopper };
    const fd = form({ productSlug: "cs-p", quantity: 1, email: user.shopper.email, method: "blitz", agreeTerms: "on" });
    fd.append("heardFrom", new File(["x"], "x.txt"));
    await expect(startCheckout(null, fd)).rejects.toThrow("REDIRECT /paid/");
  });

  test("if saving the source fails, the order still goes through", async () => {
    const noise = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`alter table sale_sources rename column heard_from to gone`);
    const o = await buy("shopper", 1, { heard: "friend" });
    await db.execute(sql`alter table sale_sources rename column gone to heard_from`);
    expect(o.paymentStatus).toBe("paid");
    expect(await sourceOf(o.id)).toBeUndefined();
    noise.mockRestore();
  });

  test("a payment that fails or never comes is in no report", async () => {
    const noise = vi.spyOn(console, "error").mockImplementation(() => {});
    const look = async () => ({ heard: await heardAnswers(db, await newOrders(db), {}), sources: (await asidFeedWithSources(db)).sources.month });
    const before = await look();
    h.payFails = true;
    expect(await send("shopper", 1, { heard: "friend" })).toMatchObject({ ok: false });
    h.payFails = false;
    const open = await buy("shopper", 1, { heard: "friend", pay: false });
    expect(open.paymentStatus).toBe("pending");
    expect(await look()).toEqual(before);
    // The same order counts once it is paid.
    await markOrderPaid(open.id, { method: "blitz" });
    expect(await look()).not.toEqual(before);
    noise.mockRestore();
  });
});

describe("wholesale and hand entries", () => {
  test("a partner's own purchase takes no answer, at the partner price or below it", async () => {
    expect(await short((await buy("partner", 5, { heard: "tiktok_live" })).id)).toEqual(["wholesale", null, "shop_record", null]);
    expect(await short((await buy("partner", 1, { heard: "tiktok_live" })).id)).toEqual(["unknown", null, "unknown", null]);
  });

  test("the question is on the retail checkout and nowhere else", async () => {
    const page = async (who: string | null) => {
      h.session = who ? { user: user[who] } : null;
      return renderToStaticMarkup(await CheckoutPage({ params: Promise.resolve({ slug: "cs-p" }), searchParams: Promise.resolve({}) }));
    };
    for (const who of [null, "shopper"]) {
      const html = await page(who);
      expect(html).toContain("How did you hear about us? (optional)");
      const field = /<select id="heardFrom"[^>]*>.*?<\/select>/.exec(html)![0];
      expect(field).not.toContain("required");
      expect(field).toMatch(/<option value="" [^>]*selected="">Skip this<\/option>/);
    }
    for (const who of ["partner", "coach"]) expect(await page(who)).not.toContain("How did you hear");
    for (const f of ["src/components/portal/order-form.tsx", "src/lib/portal/checkout.ts", "src/lib/wholesale/store.ts", "src/app/pay/w/[token]/page.tsx"]) expect(readFileSync(f, "utf8")).not.toMatch(/heardFrom|hear about us/i);
  });

  test("payment links, bulk and manual sales have no answer", async () => {
    h.session = { user: user.admin };
    const r = await createWholesaleOrder(db, { partnerId, productId, quantity: 5, unitPriceCents: 30000, expectedTotalCents: 150000, currency: "USD", actorUserId: user.admin.id }, deps);
    expect(r.ok).toBe(true);
    expect((await addBulkSale(form({ coachName: "Hand Coach", accounts: 2, revenue: 800, profit: 200, soldOn: "2026-12-20", heardFrom: "friend" }))).ok).toBe(true);
    expect((await addManualOrder(form({ customerName: "Hand Buyer", amount: 500, soldOn: "2026-12-20", accounts: 1, heardFrom: "friend" }))).ok).toBe(true);
    const rows = (await db.select().from(s.saleSources)).filter((x) => !x.orderId);
    expect(rows).toHaveLength(3);
    expect(rows.every((x) => x.heardFrom === null)).toBe(true);
  });
});

describe("credit, commission and price", () => {
  const credit = async (o: typeof s.orders.$inferSelect) => ({
    order: { source: o.source, partnerId: o.partnerId, affiliateId: o.affiliateId, referralCode: o.referralCode, totalCents: o.totalCents, unitPriceCents: o.unitPriceCents, discountCents: o.discountCents, paymentStatus: o.paymentStatus },
    affiliate: (await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id))).map((c) => [c.affiliateId, c.amountCents, c.status]),
    partner: (await db.select().from(s.commissions).where(eq(s.commissions.orderId, o.id))).map((c) => [c.partnerId, c.amountCents, c.status]),
  });

  test.each([
    ["a plain order", "shopper", 1, () => ({}), 0],
    ["a tracked link", "shopper", 1, () => ({ cookies: live() }), 0],
    ["an affiliate's typed code", "shopper", 2, () => ({ code: "CSAFF" }), 1],
    ["an affiliate's link", "shopper", 1, () => ({ cookies: { acc_aff: "CSAFF" } }), 1],
    ["a partner's link", "shopper", 1, () => ({ cookies: { acc_ref: coachId } }), 1],
    ["a partner at the partner price with a code", "partner", 5, () => ({ code: "CSAFF" }), 0],
  ] as const)("%s: identical with and without every answer", async (_n, who, qty, opts, rows) => {
    const want = await credit(await buy(who, qty, opts()));
    expect(want.affiliate.length + want.partner.length).toBe(rows);
    for (const heard of [...HEARD_FROM.map((x) => x.key), "made up"]) expect(await credit(await buy(who, qty, { ...opts(), heard }))).toEqual(want);
  });

  test("a mistyped code keeps the credit of the link the buyer came through, once", async () => {
    const link = { cookies: { acc_aff: "CSAFF" } };
    const want = await credit(await buy("shopper", 1, link));
    const typo = await buy("shopper", 1, { ...link, code: "CSAFX" });
    expect(await credit(typo)).toEqual(want);
    expect(want.affiliate).toHaveLength(1);
    // It is recorded as the link it was, not as something the buyer typed.
    expect((await short(typo.id))[2]).toBe("tracked_link");
    // With no link behind it, a mistyped code credits nobody, as before.
    expect((await credit(await buy("shopper", 1, { code: "CSAFX" }))).affiliate).toHaveLength(0);
  });

  test("a real typed code still wins over a link, and your own code never falls back to someone else's link", async () => {
    const [me] = await db.insert(s.users).values({ email: "cs-own@example.test" }).returning();
    user.own = { id: me.id, email: me.email! };
    const [mine] = await db.insert(s.affiliates).values({ userId: me.id, code: "CSOWN", displayName: "Own" } as never).returning();
    const link = { cookies: { acc_aff: "CSAFF" } };
    expect((await credit(await buy("shopper", 1, { ...link, code: "CSOWN" }))).affiliate.map((r) => r[0])).toEqual([mine.id]);
    expect((await credit(await buy("own", 1, { ...link, code: "CSOWN" }))).affiliate).toHaveLength(0);
  });

  test("nothing that decides money reads the answer", () => {
    for (const f of ["src/lib/orders/credit.ts", "src/lib/pricing.ts", "src/lib/payments/mark-paid.ts", "src/lib/promo-status.ts", "src/lib/feeds/asid.ts"]) expect(readFileSync(f, "utf8")).not.toMatch(/heard/i);
  });
});

describe("afterwards", () => {
  test("a repeat buyer is still a repeat buyer, whatever they answer", async () => {
    await buy("repeat", 1, { heard: "friend" });
    const o = await buy("repeat", 1, { heard: "tiktok_video" });
    const facts = await saleFacts(db, await newOrders(db));
    expect(facts.get(`retail:${o.id}`)).toMatchObject({ repeat: "repeat", buyer: "retail", last: { channel: "post", platform: "tiktok" } });
  });

  test("the owner can correct the source, and the answer stays as it was said", async () => {
    const o = await buy("shopper", 1, { heard: "instagram" });
    h.session = { user: user.admin };
    expect(await updateSaleSource("order", o.id, form({ sourceChannel: "live", sourcePlatform: "tiktok", heardFrom: "friend" }))).toEqual({ ok: true });
    expect(await short(o.id)).toEqual(["live", "tiktok", "owner_chose", "instagram"]);
  });

  test("it moves to bulk with the sale, and a deleted sale's audit entry keeps it", async () => {
    const o = await buy("mover", 1, { heard: "message" });
    h.session = { user: user.admin };
    expect((await moveOrderToBulk(o.id, form({ coachName: "Moved Coach", accounts: 1, revenue: 500, profit: 100, soldOn: "2026-12-20" }))).ok).toBe(true);
    const [b] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.coachName, "Moved Coach"));
    expect((await db.select().from(s.saleSources).where(eq(s.saleSources.bulkSaleId, b.id)))[0]).toMatchObject({ heardFrom: "message", lastChannel: "outreach", knownBy: "buyer_said" });
    const gone = await buy("shopper", 1, { heard: "friend" });
    h.session = { user: user.admin };
    expect((await deleteSiteOrder(gone.id)).ok).toBe(true);
    const [log] = await db.select().from(s.auditLogs).where(sql`${s.auditLogs.action} = 'order.deleted' and ${s.auditLogs.entityId} = ${gone.id}`);
    expect(log.metadata).toMatchObject({ saleSource: { heardFrom: "friend" } });
  });

  test("the owner's card counts each answer once and says how many were used", async () => {
    const before = new Map((await heardAnswers(db, await newOrders(db), {})).map((x) => [x.key, x]));
    await buy("shopper", 1, { heard: "friend" });
    await buy("shopper", 1, { heard: "friend", cookies: live() });
    // A typed code is a referral the buyer named, and not this answer.
    await buy("shopper", 1, { heard: "friend", code: "CSAFF" });
    const now = (await heardAnswers(db, await newOrders(db), {})).find((x) => x.key === "friend")!;
    const was = before.get("friend") ?? { sales: 0, counted: 0 };
    expect([now.sales - was.sales, now.counted - was.counted]).toEqual([3, 1]);
    expect(await heardAnswers(db, await newOrders(db), { to: new Date("2020-01-01") })).toEqual([]);
  });

  test("the ASID feed keeps its shape: the answer is a normal source in it, with no mark of its own", async () => {
    const feed = await asidFeedWithSources(db);
    const text = JSON.stringify(feed);
    expect(text).not.toMatch(/heard|buyer_said|tiktok_video/);
    expect(Object.keys(feed.sources.month.total).sort()).toEqual(["accounts", "buyerTypes", "channels", "contributionCents", "firstTouch", "notRecordedSales", "paymentMethods", "repeat", "revenueCents", "sales", "tags", "unknownSales"]);
  });
});
