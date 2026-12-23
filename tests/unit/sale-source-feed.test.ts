import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Fictional buyers, partners and links in an in-memory database.
const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asidFeed, asidFeedWithSources } from "@/lib/feeds/asid";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";

const NOW = new Date("2026-12-23T17:00:00Z");
const FIXTURE = "tests/fixtures/asid-feed.sources-1.json";
const PRIVATE = ["secret-buyer@example.test", "Secret Coach", "Secret Walk-in", "SECRETCODE", "secret note", "Secret LIVE name", "SECRETAFF", "dm-secret", "Secret Org"];
let db: Database;
let feed: Awaited<ReturnType<typeof asidFeedWithSources>>;
type Src = Partial<typeof s.saleSources.$inferInsert>;

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const user = async (email: string) => (await db.insert(s.users).values({ email }).returning())[0].id;
  const [buyer, other, coach, affUser, demo] = [await user(PRIVATE[0]), await user("b2@example.test"), await user("b3@example.test"), await user("b4@example.test"), await user(DEMO_EMAILS[0])];
  const [p] = await db.insert(s.products).values({ slug: "p", name: "p", tierLabel: "T", followerMin: 0, retailPriceCents: 55000, costCents: 18000 } as never).returning();
  const [org] = await db.insert(s.partners).values({ userId: coach, businessName: PRIVATE[8] }).returning();
  const [aff] = await db.insert(s.affiliates).values({ userId: affUser, code: PRIVATE[6] }).returning();
  await db.insert(s.sourceTags).values([
    { tag: "live-7k3mq9", label: PRIVATE[5], channel: "live", platform: "tiktok" },
    { tag: "post-x2v8bn", label: PRIVATE[5], channel: "post", platform: "instagram" },
    { tag: PRIVATE[7], label: PRIVATE[5], channel: "outreach", platform: "discord" },
  ]);
  let n = 0;
  const site = async (at: string, o: { cost?: number; status?: string; userId?: string; method?: string; src?: Src; extra?: object } = {}) => {
    const [row] = await db
      .insert(s.orders)
      .values({ orderCode: `${PRIVATE[3]}${++n}`, userId: o.userId ?? buyer, productId: p.id, quantity: 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: o.method ?? "blitz", paymentStatus: o.status ?? "paid", paidAt: new Date(at), createdAt: new Date(at), adminNotes: PRIVATE[4], ...o.extra } as never)
      .returning();
    const [d] = await db.insert(s.deliverables).values({ orderId: row.id, costCents: o.cost ?? 21000 }).returning();
    if (o.src) await db.insert(s.saleSources).values({ orderId: row.id, ...o.src });
    return { row, d };
  };
  const live: Src = { lastChannel: "live", lastPlatform: "tiktok", lastTag: "live-7k3mq9", knownBy: "tracked_link" };
  // Older sales and an older replacement: one total, not split.
  await site("2026-12-05T15:00:00Z", { cost: 20000 });
  await db.insert(s.bulkSales).values({ coachName: PRIVATE[1], accounts: 3, revenueCents: 90000, profitCents: 24000, soldAt: new Date("2026-12-06T12:00:00Z"), createdAt: new Date("2026-12-06T12:00:00Z") });
  await db.insert(s.replacements).values({ accounts: 1, costCents: 18000, replacedAt: new Date("2026-12-19T12:00:00Z") });
  // First and last differ: counted once.
  const twice = await site("2026-12-18T18:00:00Z", { src: { ...live, firstChannel: "post", firstPlatform: "instagram", firstTag: "post-x2v8bn" } });
  // Replaced four days later: the cost lands on the 22nd under the same source.
  await db.insert(s.deliverables).values({ orderId: twice.row.id, replacesDeliverableId: twice.d.id, costCents: 19000, createdAt: new Date("2026-12-22T18:00:00Z") });
  // A second LIVE sale the same day by someone new, refunded.
  await site("2026-12-18T19:00:00Z", { userId: other, status: "refunded", method: "paypal", src: { ...live, firstChannel: "live", firstPlatform: "tiktok", firstTag: "live-7k3mq9" } });
  // An affiliate order, with its commission.
  const ref = await site("2026-12-19T18:00:00Z", { userId: other, src: { lastChannel: "referral", knownBy: "buyer_said" }, extra: { source: "referral", affiliateId: aff.id, referralCode: PRIVATE[6] } });
  await db.insert(s.affiliateCommissions).values({ affiliateId: aff.id, orderId: ref.row.id, amountCents: 5000 });
  await site("2026-12-20T18:00:00Z", { src: { lastChannel: "website", lastPlatform: "website", firstChannel: "website", firstPlatform: "website", knownBy: "shop_record" } });
  await site("2026-12-20T19:00:00Z", { src: { lastChannel: "unknown" } });
  await site("2026-12-20T20:00:00Z", { src: { lastChannel: "outreach", lastPlatform: "discord", lastTag: PRIVATE[7], knownBy: "owner_chose" } });
  // After the cutoff, with no row.
  await site("2026-12-21T18:00:00Z");
  // A partner's own site order, then a paid and an unpaid payment link.
  await site("2026-12-21T19:00:00Z", { userId: coach, src: { lastChannel: "wholesale", knownBy: "shop_record" }, extra: { source: "partner", partnerId: org.id } });
  for (const [i, status] of ["paid", "unpaid"].entries()) {
    const at = new Date("2026-12-22T15:00:00Z");
    const [b] = await db.insert(s.bulkSales).values({ coachName: PRIVATE[1], accounts: 5, revenueCents: 150000, profitCents: 0, soldAt: at, createdAt: at, paymentStatus: status }).returning();
    await db.insert(s.bulkPaymentLinks).values({ bulkSaleId: b.id, orderCode: `WS-${i}`, token: `tok-${i}`, partnerId: org.id, productId: p.id, quantity: 5, unitPriceCents: 30000, totalCents: 150000, expiresAt: at });
    await db.insert(s.saleSources).values({ bulkSaleId: b.id, lastChannel: "wholesale", knownBy: "shop_record" });
  }
  // By hand: a manual sale from a post, and a bulk order moved from the site.
  const at = new Date("2026-12-22T12:00:00Z");
  const [m] = await db.insert(s.manualOrders).values({ customerName: PRIVATE[2], amountCents: 45000, accounts: 1, soldAt: at, createdAt: at }).returning();
  await db.insert(s.saleSources).values({ manualOrderId: m.id, lastChannel: "post", lastPlatform: "instagram", lastTag: "post-x2v8bn", knownBy: "buyer_said" });
  const [moved] = await db.insert(s.bulkSales).values({ coachName: PRIVATE[1], accounts: 2, revenueCents: 80000, profitCents: 0, soldAt: at, createdAt: at }).returning();
  await db.insert(s.saleSources).values({ bulkSaleId: moved.id, ...live, movedPaymentMethod: "venmo", movedBuyerUserId: buyer });
  // Never counted.
  await site("2026-12-21T20:00:00Z", { status: "pending", src: live });
  await site("2026-12-21T21:00:00Z", { userId: demo, src: live });
  feed = await asidFeedWithSources(db, NOW);
}, 60_000);

type Fig = { sales: number; revenueCents: number; contributionCents: number; accounts: number };
const add = (rows: Fig[]) =>
  rows.reduce((t, r) => ({ sales: t.sales + r.sales, revenueCents: t.revenueCents + r.revenueCents, contributionCents: t.contributionCents + r.contributionCents, accounts: t.accounts + r.accounts }), { sales: 0, revenueCents: 0, contributionCents: 0, accounts: 0 });
const day = (d: string) => feed.sources.month.days.find((x) => x.day === d)!;

describe("sales by source in the ASID feed", () => {
  test("every split adds up to the feed's own totals, for the month and each day", () => {
    const pairs = [[feed.sources.month.total, feed.month.total] as const, ...feed.sources.month.days.map((d, i) => [d, feed.month.days[i]] as const)];
    expect(pairs).toHaveLength(32);
    for (const [src, own] of pairs) {
      const want = { sales: own.siteOrders + own.manualOrders + own.bulkOrders, revenueCents: own.revenueCents, contributionCents: own.contributionCents, accounts: own.accounts };
      expect(src).toMatchObject(want);
      for (const split of [src.channels, src.buyerTypes, src.repeat, src.paymentMethods]) expect(add(split)).toEqual(want);
      expect(src.firstTouch.reduce((t, f) => t + f.sales, 0)).toBe(want.sales);
      expect(src.tags.reduce((t, f) => t + f.sales, 0)).toBeLessThanOrEqual(want.sales);
    }
    expect(feed.sources.month.total.sales).toBeGreaterThan(10);
    expect(add(feed.sources.month.days)).toEqual(add([feed.sources.month.total]));
  });

  test("two touches on one sale count once, by the last; the first is a view of its own", () => {
    expect(day("2026-12-18")).toMatchObject({
      sales: 2,
      channels: [{ channel: "live", platform: "tiktok", sales: 2, revenueCents: 55000 }],
      firstTouch: [{ channel: "live", platform: "tiktok", sales: 1 }, { channel: "post", platform: "instagram", sales: 1 }],
      tags: [{ tag: "live-7k3mq9", channel: "live", sales: 2, accounts: 2 }],
    });
  });

  test("a later replacement is a cost under the source of the sale it belongs to, with no sale", () => {
    expect(day("2026-12-22").channels.find((c) => c.channel === "live")).toMatchObject({ sales: 1, revenueCents: 80000, contributionCents: 80000 - 36000 - 19000 });
  });

  test("unknown and not recorded are counted and kept apart", () => {
    const t = feed.sources.month.total;
    expect([t.unknownSales, t.notRecordedSales]).toEqual([1, 3]);
    expect(t.channels.find((c) => c.channel === "not_recorded")).toMatchObject({ sales: 3, platform: null });
    expect(day("2026-12-19").channels.find((c) => c.channel === "not_recorded")).toMatchObject({ sales: 0, contributionCents: -18000 });
  });

  test("buyer type, repeat status and payment method come from the sale, not from its source", () => {
    const by = (rows: ({ key: string } & Fig)[]) => Object.fromEntries(rows.map((r) => [r.key, r.sales]));
    const t = feed.sources.month.total;
    expect(by(t.buyerTypes)).toEqual({ older: 2, retail: 8, wholesale: 3 });
    // The buyer with an older sale is a repeat buyer from the first new one; a refund alone makes nobody a repeat buyer.
    expect(by(t.repeat)).toEqual({ new: 3, older: 2, repeat: 7, unknown: 1 });
    expect(by(t.paymentMethods)).toEqual({ blitz: 8, older: 2, paypal: 1, unknown: 1, venmo: 1 });
  });

  test("nothing private leaves: no names, codes, notes or link names, and tags only for LIVEs and posts", () => {
    const text = JSON.stringify(feed);
    for (const p of PRIVATE) expect(text).not.toContain(p);
    expect(text).not.toMatch(/@|https?:|WS-|tok-/);
    expect(new Set(feed.sources.month.total.tags.map((t) => t.channel))).toEqual(new Set(["live", "post"]));
    const keys = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
          keys.add(k);
          walk(x);
        }
    };
    walk(feed.sources);
    expect([...keys].sort()).toEqual(
      ["accounts", "buyerTypes", "channel", "channels", "contributionCents", "countedBy", "day", "days", "firstTouch", "key", "month", "notRecordedSales", "paymentMethods", "platform", "repeat", "revenueCents", "sales", "tag", "tags", "total", "unknownSales", "v"],
    );
  });

  test("without the header the feed is what it always was, byte for byte", async () => {
    const plain = JSON.stringify(await asidFeed(db, NOW));
    const { sources, ...rest } = feed;
    expect(sources.v).toBe(1);
    expect(JSON.stringify(rest)).toBe(plain);
    const { env } = await import("@/lib/env");
    const { GET } = await import("@/app/api/feeds/asid/route");
    const secret = "x".repeat(40);
    env.ASID_FEED_SECRET = secret;
    const call = async (extra: Record<string, string>) => (await GET(new Request("http://localhost/api/feeds/asid", { headers: { authorization: `Bearer ${secret}`, ...extra } }))).json();
    expect(await call({})).not.toHaveProperty("sources");
    expect(await call({ "x-asid-accept": "sources-2" })).not.toHaveProperty("sources");
    expect(await call({ "x-asid-accept": "sources-1" })).toHaveProperty("sources.v", 1);
    env.ASID_FEED_SECRET = undefined;
  });

  test("the agreed example has not changed (for the receiver in ASID)", () => {
    const text = `${JSON.stringify(feed.sources, null, 1)}\n`;
    if (!existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n")).toBe(text);
  });
});
