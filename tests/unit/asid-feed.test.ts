import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Fictional buyers and suppliers in an in-memory database.
const h = vi.hoisted(() => ({ db: null as unknown as Database, touched: 0 }));
vi.mock("@/lib/db", () => ({
  get db() {
    h.touched++;
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asidFeed, type AsidFeed } from "@/lib/feeds/asid";
import { feedAccess } from "@/lib/feeds/auth";
import { overviewMoney } from "@/lib/admin/dashboard";
import { parseMetricsRange } from "@/lib/admin/metrics-range";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";

const NOW = new Date("2026-12-23T17:00:00Z");
const FIXTURE = "tests/fixtures/asid-feed.v1.json";
let db: Database;
let feed: AsidFeed;
const PRIVATE = ["buyer-private@example.test", "Private Coach", "Private Walk-in", "PRIVCODE", "private note", "private-login"];

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const user = async (email: string) => (await db.insert(s.users).values({ email } as never).returning())[0].id;
  const buyer = await user(PRIVATE[0]);
  const demo = await user(DEMO_EMAILS[0]);
  const product = async (slug: string, costCents: number) =>
    (await db.insert(s.products).values({ slug, name: slug, tierLabel: "T", followerMin: 0, retailPriceCents: 55000, costCents } as never).returning())[0].id;
  const known = await product("known", 18000);
  const noCost = await product("no-cost", 0);
  await db.insert(s.suppliers).values({ name: "Fictional supplier", notes: PRIVATE[4] } as never);
  let n = 0;
  const site = async (o: { at: string; cost?: number | null; productId?: string; userId?: string; status?: string; created?: string }) => {
    const [row] = await db
      .insert(s.orders)
      .values({ orderCode: `${PRIVATE[3]}${++n}`, userId: o.userId ?? buyer, productId: o.productId ?? known, quantity: 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "zelle", paymentStatus: o.status ?? "paid", paidAt: new Date(o.at), createdAt: new Date(o.created ?? o.at), adminNotes: PRIVATE[4] } as never)
      .returning();
    const [d] = await db.insert(s.deliverables).values({ orderId: row.id, costCents: o.cost ?? null } as never).returning();
    return { row, d };
  };
  // Older sale, before costs were tracked per account.
  await site({ at: "2026-12-05T15:00:00Z", cost: 20000 });
  await db.insert(s.bulkSales).values({ coachName: PRIVATE[1], accounts: 3, revenueCents: 90000, profitCents: 24000, soldAt: new Date("2026-12-06T05:00:00Z"), createdAt: new Date("2026-12-06T12:00:00Z") } as never);
  // November, for the previous month.
  await db.insert(s.manualOrders).values({ customerName: PRIVATE[2], amountCents: 45000, profitCents: 10000, soldAt: new Date("2026-11-30T12:00:00Z"), createdAt: new Date("2026-11-30T12:00:00Z") } as never);
  // $550 of revenue and $210 of cost.
  await site({ at: "2026-12-18T18:00:00Z", cost: 21000 });
  // No stock yet, but the product has a usual cost: estimated.
  await site({ at: "2026-12-19T18:00:00Z" });
  // No stock and no usual cost: unknown, never profit.
  await site({ at: "2026-12-20T18:00:00Z", productId: noCost });
  // Sold on the 20th at 11:30 PM New York time, replaced on the 22nd.
  const r = await site({ at: "2026-12-21T04:30:00Z", cost: 21000 });
  await db.insert(s.deliverables).values({ orderId: r.row.id, replacesDeliverableId: r.d.id, costCents: 19000, createdAt: new Date("2026-12-22T18:00:00Z") } as never);
  // Refunded, a pretend buyer, and one not paid.
  await site({ at: "2026-12-21T18:00:00Z", cost: 21000, status: "refunded" });
  await site({ at: "2026-12-21T19:00:00Z", cost: 21000, userId: demo });
  await site({ at: "2026-12-21T20:00:00Z", status: "pending" });
  feed = await asidFeed(db, NOW);
}, 60000);

const day = (d: string) => feed.month.days.find((x) => x.day === d)!;

describe("ASID feed", () => {
  test("$550 less $210 is $340 before expenses; a missing cost is estimated or unknown, never free", () => {
    expect(day("2026-12-18")).toMatchObject({ salesCents: 55000, stockCostCents: 21000, estimatedCostCents: 0, unknownCostRevenueCents: 0, contributionCents: 34000 });
    expect(day("2026-12-19")).toMatchObject({ salesCents: 55000, stockCostCents: 18000, estimatedCostCents: 18000, contributionCents: 37000 });
    // The unknown order adds revenue and no profit; the other sale that day has its cost.
    expect(day("2026-12-20")).toMatchObject({ salesCents: 110000, unknownCostRevenueCents: 55000, contributionCents: 34000 });
    expect(feed.month.total).toMatchObject({ unknownCostOrders: 1, exact: false });
  });

  test("equals the Overview for the same month, field for field", async () => {
    const [m, p] = await overviewMoney(db, [parseMetricsRange({ range: "month" }, NOW), parseMetricsRange({ range: "month" }, new Date("2026-11-15T12:00:00Z"))]);
    expect(feed.month.total.revenueCents).toBe(m.revenueCents);
    expect(feed.month.total.contributionCents).toBe(m.contributionCents);
    expect(feed.month.total.accounts).toBe(m.orders.accounts);
    expect(feed.previous).toMatchObject({ month: "2026-11", total: { revenueCents: p.revenueCents, contributionCents: 10000 } });
  });

  test("days add up to the month in every field, with a sale and its replacement on different days", () => {
    expect(feed.month.days).toHaveLength(31);
    for (const key of Object.keys(feed.month.days[0]).filter((k) => k !== "day")) {
      const sum = feed.month.days.reduce((t, d) => t + (d as unknown as Record<string, number>)[key], 0);
      expect([key, sum]).toEqual([key, (feed.month.total as unknown as Record<string, number>)[key]]);
    }
    expect(day("2026-12-22")).toMatchObject({ salesCents: 0, replacementCents: 19000, contributionCents: -19000, siteOrders: 0 });
  });

  test("everything between revenue and contribution is taken off once", () => {
    for (const m of [...feed.month.days, feed.month.total, feed.previous.total]) {
      expect(m.contributionCents).toBe(m.olderProfitCents + m.salesCents - m.refundCents - m.stockCostCents - m.unknownCostRevenueCents - m.replacementCents - m.commissionCents);
      expect(m.revenueCents).toBe(m.olderRevenueCents + m.salesCents - m.refundCents);
    }
  });

  test("a sale at midnight New York time and one late in the evening stay on their day", () => {
    expect(day("2026-12-06").olderRevenueCents).toBe(90000);
    expect(day("2026-12-05")).toMatchObject({ olderRevenueCents: 55000, olderProfitCents: 35000 });
    expect(day("2026-12-20").siteOrders).toBe(2);
  });

  test("refunds come off, pretend buyers and unpaid orders never count", () => {
    expect(day("2026-12-21")).toMatchObject({ salesCents: 55000, refundCents: 55000, revenueCents: 0, contributionCents: -21000 });
  });

  test("nothing private leaves, and no field is added without a decision", () => {
    const text = JSON.stringify(feed);
    for (const p of PRIVATE) expect(text).not.toContain(p);
    expect(text).not.toMatch(/@|https?:|\/admin/);
    expect(Object.keys(feed)).toEqual(["v", "generatedAt", "timezone", "today", "month", "previous", "position", "attention", "suppliers"]);
    expect(Object.keys(feed.suppliers[0])).toEqual(["name", "readyUnits", "unitsOwed", "avgLeadDays", "deliveries", "reviewed", "approvedPct", "accountsUsed", "accountsReplaced"]);
    expect(feed.attention.every((a) => Object.keys(a).join() === "key,title,count")).toBe(true);
  });

  test("the agreed example has not changed (the same file is in ASID)", () => {
    const text = `${JSON.stringify(feed, null, 1)}\n`;
    if (!existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n")).toBe(text);
  });

  test("closed without a secret, refused with a wrong one, before the database is touched", async () => {
    const good = "x".repeat(40);
    expect(feedAccess(`Bearer ${good}`, undefined)).toBe("closed");
    expect(feedAccess("Bearer ", "")).toBe("closed");
    expect(feedAccess("Bearer short", "short")).toBe("closed");
    expect(feedAccess(null, good)).toBe("unauthorized");
    expect(feedAccess(good, good)).toBe("unauthorized");
    expect(feedAccess(`Bearer ${good}`, good)).toBe("ok");
    const { env } = await import("@/lib/env");
    const { GET } = await import("@/app/api/feeds/asid/route");
    const call = (a?: string) => GET(new Request("http://localhost/api/feeds/asid", a ? { headers: { authorization: a } } : {}));
    const before = h.touched;
    env.ASID_FEED_SECRET = undefined;
    expect((await call(`Bearer ${good}`)).status).toBe(503);
    env.ASID_FEED_SECRET = good;
    expect((await call()).status).toBe(401);
    expect(h.touched).toBe(before);
    const ok = await call(`Bearer ${good}`);
    expect([ok.status, ok.headers.get("cache-control")]).toEqual([200, "no-store"]);
    env.ASID_FEED_SECRET = undefined;
  });
});
