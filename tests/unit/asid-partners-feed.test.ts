import { beforeAll, describe, expect, test, vi } from "vitest";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Fictional buyers and partners in an in-memory database.
const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/env", () => ({ env: { ASID_FEED_SECRET: "a".repeat(40) } }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asidPartners, asidStock, asidWholesale } from "@/lib/feeds/asid-partners";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";

const NOW = new Date("2026-12-23T17:00:00Z");
let db: Database;
let n = 0;

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const user = async (email: string, name?: string) => (await db.insert(s.users).values({ email, name }).returning())[0].id;
  const aff = async (userId: string, code: string, username?: string) => (await db.insert(s.affiliates).values({ userId, code, username }).returning())[0].id;
  const [p] = await db.insert(s.products).values({ slug: "p", name: "p", tierLabel: "T", followerMin: 0, retailPriceCents: 55000, costCents: 18000 } as never).returning();
  const buyer = await user("private-buyer@example.test", "Private Buyer");
  const both = await user("both@example.test", "Ola Berg");
  const [ola, twin, mail] = [await aff(both, "OLACODE"), await aff(await user("t@example.test", "ola berg"), "TWINCODE"), await aff(await user("m@example.test", "m@example.test"), "MAILCODE", "mailhandle")];
  const [olaOrg] = await db.insert(s.partners).values({ userId: both, businessName: "Berg Agency" }).returning();
  const coachUser = await user("coach@example.test", "Coach");
  const [coach] = await db.insert(s.partners).values({ userId: coachUser, businessName: "Coach Program" }).returning();
  const sale = async (at: string, o: { by?: string; org?: string; status?: string; comm?: string; qty?: number; userId?: string; source?: string; channel?: string } = {}) => {
    const [row] = await db.insert(s.orders).values({ orderCode: `PRIVATE${++n}`, userId: o.userId ?? buyer, productId: p.id, quantity: o.qty ?? 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "blitz", paymentStatus: o.status ?? "paid", paidAt: new Date(at), createdAt: new Date(at), affiliateId: o.by, partnerId: o.org, source: o.source ?? "retail" } as never).returning();
    if (o.by) await db.insert(s.affiliateCommissions).values({ affiliateId: o.by, orderId: row.id, amountCents: 10000, status: (o.comm ?? "pending") as never });
    if (o.org) await db.insert(s.commissions).values({ partnerId: o.org, orderId: row.id, amountCents: 10000 });
    if (o.channel) await db.insert(s.saleSources).values({ orderId: row.id, lastChannel: o.channel, knownBy: "buyer_said" });
  };
  await sale("2026-12-02T15:00:00Z", { by: ola, qty: 2, channel: "referral" });
  // Saved with both: the affiliate has it, once.
  await sale("2026-12-03T15:00:00Z", { by: ola, org: coach.id, source: "referral" });
  // The same person's organisation is the same partner.
  await sale("2026-12-04T15:00:00Z", { org: olaOrg.id, source: "referral" });
  await sale("2026-12-05T15:00:00Z", { by: twin });
  await sale("2026-12-05T16:00:00Z", { by: mail });
  await sale("2026-12-06T15:00:00Z", { org: coach.id, source: "referral" });
  // A partner buying with an affiliate's code is that affiliate's sale.
  await sale("2026-12-06T16:00:00Z", { by: twin, userId: coachUser });
  await sale("2026-12-07T15:00:00Z", { channel: "referral" });
  // None of these count: own purchases, refunded, reversed, unpaid, no referral, a demo buyer, other months in New York.
  await sale("2026-12-07T16:00:00Z", { org: coach.id, userId: coachUser, source: "referral", channel: "referral" });
  await sale("2026-12-07T17:00:00Z", { org: coach.id, source: "partner" });
  await sale("2026-12-08T15:00:00Z", { by: ola, status: "refunded", comm: "reversed", channel: "referral" });
  await sale("2026-12-08T16:00:00Z", { by: ola, comm: "reversed" });
  await sale("2026-12-08T17:00:00Z", { by: ola, status: "pending" });
  await sale("2026-12-08T18:00:00Z", { channel: "website" });
  await sale("2026-12-08T19:00:00Z", { by: ola, userId: await user(DEMO_EMAILS[0]) });
  await sale("2026-12-01T04:59:00Z", { by: ola });
  await sale("2027-01-01T05:00:00Z", { by: ola });

  // Wholesale by payment link. Only the paid one of this month counts.
  const bulk = async (at: string, accounts: number, status: string | null, partnerId?: string) => {
    const [row] = await db.insert(s.bulkSales).values({ coachName: "Private Note", accounts, revenueCents: accounts * 50000, profitCents: 0, soldAt: new Date(at), paymentStatus: status }).returning();
    if (partnerId) await db.insert(s.bulkPaymentLinks).values({ bulkSaleId: row.id, orderCode: `WS-PRIVATE${++n}`, token: `PRIVATE${n}`, partnerId, productId: p.id, quantity: accounts, unitPriceCents: 50000, totalCents: accounts * 50000, expiresAt: new Date("2027-02-01") });
  };
  await bulk("2026-12-19T15:00:00Z", 5, "paid", coach.id);
  await bulk("2026-12-20T15:00:00Z", 7, "unpaid", coach.id);
  await bulk("2026-12-20T15:00:00Z", 7, "cancelled", coach.id);
  await bulk("2026-12-01T04:59:00Z", 7, "paid", coach.id);
  await bulk("2026-12-20T15:00:00Z", 7, null);

  const [sup] = await db.insert(s.suppliers).values({ name: "Supplier" } as never).returning();
  const po = async (units: number, paid: number, more: object = {}) => {
    const [row] = await db.insert(s.purchaseOrders).values({ reference: `PO-${++n}`, supplierId: sup.id, units, unitPriceCents: 21000, status: "ordered", ...more }).returning();
    if (paid) await db.insert(s.supplierPayments).values({ supplierId: sup.id, purchaseOrderId: row.id, kind: "advance", amountCents: paid, paidOn: "2026-12-01" });
  };
  await po(5, 5 * 21000);
  await po(4, 2 * 21000 + 500); // Two and a bit paid: two.
  await po(3, 0); // Owed, not prepaid.
  await po(1, 3 * 21000); // Paid too much: never more than it expects.
  await po(9, 9 * 21000, { status: "cancelled", unitsCancelled: 9 });
  await po(9, 9 * 21000, { status: "draft" });
  await po(9, 9 * 21000, { isTest: true });
}, 60_000);

describe("partner totals for ASID", () => {
  test("each paid sale is under one partner, with names and counts only", async () => {
    const r = await asidPartners(db, NOW);
    expect(r).toEqual({
      v: 1,
      month: "2026-12",
      rows: [
        { name: "Ola Berg (1)", sales: 3, accounts: 4 },
        { name: "ola berg (2)", sales: 2, accounts: 2 },
        { name: "Coach Program", sales: 1, accounts: 1 },
        { name: "mailhandle", sales: 1, accounts: 1 },
      ],
      otherSales: 1,
    });
    expect(JSON.stringify(r)).not.toMatch(/@|CODE|PRIVATE|Private|Cents/);
  });
  test("what a partner bought for itself is apart from the sales they referred", async () => {
    const r = await asidWholesale(db, NOW);
    expect(r).toEqual({ v: 1, month: "2026-12", rows: [{ name: "Coach Program", sales: 1, accounts: 5 }] });
    expect((await asidPartners(db, NOW)).rows.find((x) => x.name === "Coach Program")).toMatchObject({ sales: 1, accounts: 1 });
    expect(JSON.stringify(r)).not.toMatch(/@|PRIVATE|Private|Cents/);
  });
  test("prepaid units are whole, paid for and still expected", async () => {
    expect(await asidStock(db)).toEqual({ v: 1, prepaidUnits: 5 + 2 + 1 });
  });
  test("the blocks are sent only when asked for", async () => {
    const { GET } = await import("@/app/api/feeds/asid/route");
    const call = async (headers: Record<string, string>) => (await GET(new Request("http://localhost/api/feeds/asid", { headers }))) as Response;
    const auth = { authorization: `Bearer ${"a".repeat(40)}` };
    expect((await call({ "x-asid-partners": "1" })).status).toBe(401);
    const plain = Object.keys(await (await call(auth)).json());
    expect(plain).not.toContain("partners");
    expect(Object.keys(await (await call({ ...auth, "x-asid-partners": "2" })).json())).toEqual(plain);
    expect(Object.keys(await (await call({ ...auth, "x-asid-partners": "1" })).json())).toEqual([...plain, "partners", "stock"]);
    expect(Object.keys(await (await call({ ...auth, "x-asid-partners": "1", "x-asid-accept": "sources-1" })).json())).toEqual([...plain, "sources", "partners", "stock"]);
    expect(Object.keys(await (await call({ ...auth, "x-asid-partners": "1", "x-asid-wholesale": "1" })).json())).toEqual([...plain, "partners", "stock", "wholesale"]);
  });
});
