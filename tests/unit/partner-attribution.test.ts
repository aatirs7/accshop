import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database with fictional partners, students and a
// pretend card processor. Nothing real is touched and nothing is sent.
const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
const sendEmail = vi.fn();
vi.mock("@/lib/email/resend", () => ({ sendEmail }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { overviewMoney } from "@/lib/admin/dashboard";
import { allOrderRows } from "@/lib/admin/orders-view";
import { parseMetricsRange } from "@/lib/admin/metrics-range";
import { financeTotals, supplierFinance } from "@/lib/finance/reports";
import { attributionReview, nameMatches, partnerAttribution } from "@/lib/partners/attribution";
import { reconcilePartners } from "@/lib/partners/reconcile";
import { cancelWholesaleOrder, confirmWholesalePayment, createWholesaleOrder, type Deps } from "@/lib/wholesale/store";
import { assignStock, markAccountDelivered, slotsForParent } from "@/lib/inventory/slots";
import { TEST_BUYER_EMAILS } from "@/lib/db/queries/demo-exclusion";

let db: Database;
let adminId: string, productId: string, supplierId: string;
const P: Record<"links" | "mixed" | "nameOnly" | "idle" | "lookalike", string> = { links: "", mixed: "", nameOnly: "", idle: "", lookalike: "" };
let mixedUserId: string, studentId: string, testBuyerId: string, idleUserId: string;
let seq = 0;
const blob = Buffer.from("synthetic");

let n = 0;
const paidFor = new Map<string, number>();
const deps: Deps = {
  appUrl: "http://localhost:3999",
  provider: {
    createCheckout: async (i) => ({ url: `https://pay.example.test/c/${++n}`, orderId: `bo_p_${n}`, processor: "STRIPE", idempotencyKey: `${i.orderCode}a${i.totalCents}` }),
    getStatus: async (id) => (paidFor.has(id) ? { status: "PAID", amountMinorUnits: paidFor.get(id)!, currency: "USD" } : { status: "PENDING", amountMinorUnits: 0, currency: "USD" }),
  },
};

async function link(partnerId: string, qty: number, price: number) {
  const r = await createWholesaleOrder(db, { partnerId, productId, quantity: qty, unitPriceCents: price, expectedTotalCents: qty * price, currency: "USD", actorUserId: adminId }, deps);
  if (!r.ok) throw new Error(r.error);
  return { ...r, total: qty * price, checkout: `bo_p_${n}` };
}
async function pay(l: { bulkSaleId: string; total: number; checkout: string }, amount = l.total) {
  paidFor.set(l.checkout, amount);
  const r = await confirmWholesalePayment(db, l.bulkSaleId, deps);
  return r;
}
async function site(o: { userId: string; partnerId?: string | null; source: "retail" | "partner" | "referral"; qty: number; status: "paid" | "refunded" | "pending"; method?: "zelle" | "stripe"; affiliateId?: string }) {
  const at = new Date("2026-12-18T15:00:00Z");
  const [row] = await db
    .insert(s.orders)
    .values({
      orderCode: `PAT${++seq}`,
      userId: o.userId,
      partnerId: o.partnerId ?? null,
      source: o.source,
      affiliateId: o.affiliateId ?? null,
      productId,
      quantity: o.qty,
      unitPriceCents: 40000,
      totalCents: 40000 * o.qty,
      paymentMethod: o.method ?? "zelle",
      paymentStatus: o.status,
      paidAt: o.status === "pending" ? null : at,
      createdAt: at,
    } as never)
    .returning();
  await db.insert(s.deliverables).values(Array.from({ length: o.qty }, () => ({ orderId: row.id })) as never);
  return row;
}
async function user(email: string) {
  return (await db.insert(s.users).values({ email } as never).returning())[0].id as string;
}
async function partner(name: string, userId: string | null) {
  return (await db.insert(s.partners).values({ businessName: name, status: "approved", userId, commissionRateBps: userId ? 1000 : null } as never).returning())[0].id as string;
}

/** Every table's row count: proof that reading attribution wrote nothing. */
async function rowCounts() {
  const tables = (await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`)) as unknown as { rows: { table_name: string }[] };
  const out: Record<string, number> = {};
  for (const t of tables.rows) {
    const r = (await db.execute(sql.raw(`select count(*)::int as c from "${t.table_name}"`))) as unknown as { rows: { c: number }[] };
    out[t.table_name] = r.rows[0].c;
  }
  return out;
}

const windows = () => [
  {},
  parseMetricsRange({ range: "today" }, new Date("2026-12-18T20:00:00Z")),
  parseMetricsRange({ range: "month" }, new Date("2026-12-18T20:00:00Z")),
  parseMetricsRange({ range: "custom", fromDay: "2026-12-01", toDay: "2026-12-31" }),
];

const ids: Record<string, string> = {};

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  adminId = (await db.insert(s.users).values({ email: "attr-admin@example.test", role: "admin" } as never).returning())[0].id;
  productId = (await db.insert(s.products).values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning())[0].id;
  supplierId = (await db.insert(s.suppliers).values({ name: "Fictional supplier" } as never).returning())[0].id;

  mixedUserId = await user("mixed-coach@example.test");
  studentId = await user("student@example.test");
  idleUserId = await user("idle-coach@example.test");
  testBuyerId = await user(TEST_BUYER_EMAILS[0]);
  P.links = await partner("Fictional Summit Coaching", null);
  P.mixed = await partner("Fictional Harbor Creators", mixedUserId);
  P.nameOnly = await partner("Fictional Orbit Studio", null);
  P.idle = await partner("Fictional Idle Academy", idleUserId);
  P.lookalike = await partner("Fictional Summit Coaching West", null);

  // Partner with only payment link orders, in every state.
  const a1 = await link(P.links, 10, 29000);
  await pay(a1);
  ids.a1 = a1.bulkSaleId;
  const a2 = await link(P.links, 3, 30000);
  await pay(a2);
  await link(P.links, 4, 28000); // unpaid
  const exp = await link(P.links, 2, 28000);
  await db.update(s.bulkPaymentLinks).set({ expiresAt: new Date(Date.now() - 86_400_000) }).where(eq(s.bulkPaymentLinks.bulkSaleId, exp.bulkSaleId)); // expired, not yet swept
  const can = await link(P.links, 2, 28000);
  await cancelWholesaleOrder(db, can.bulkSaleId, adminId, deps);
  const wrong = await link(P.links, 5, 28000);
  await pay(wrong, 100); // amount mismatch: payment_review
  const flagged = await link(P.links, 1, 31000);
  await pay(flagged);
  await db.update(s.bulkPaymentLinks).set({ reviewReason: "duplicate_payment", reviewOpenedAt: new Date() }).where(eq(s.bulkPaymentLinks.bulkSaleId, flagged.bulkSaleId)); // paid, review open
  ids.flagged = flagged.bulkSaleId;

  // Two of a1's ten accounts delivered.
  const slots = await slotsForParent(db, "bulk", a1.bulkSaleId);
  const stock = (
    await db
      .insert(s.stockAccounts)
      .values(Array.from({ length: 2 }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved" as const, unitCostCents: 21000 })))
      .returning({ id: s.stockAccounts.id })
  ).map((r) => r.id);
  for (let i = 0; i < 2; i++) {
    await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: stock[i], actorUserId: adminId });
    await markAccountDelivered(db, { ref: { slotId: slots[i].id }, at: new Date() });
  }

  // Mixed partner: a link, own site orders at partner price, referred students, commissions.
  const m1 = await link(P.mixed, 5, 30000);
  await pay(m1);
  await site({ userId: mixedUserId, partnerId: P.mixed, source: "partner", qty: 3, status: "paid" });
  await site({ userId: mixedUserId, partnerId: P.mixed, source: "partner", qty: 2, status: "refunded" });
  await site({ userId: mixedUserId, partnerId: P.mixed, source: "partner", qty: 1, status: "pending" }); // app payment to confirm
  // The partner's own login used an affiliate code: saved as a referral, but it is the partner's own purchase.
  await site({ userId: mixedUserId, partnerId: P.mixed, source: "referral", qty: 2, status: "paid", affiliateId: "aff_fictional" });
  const r1 = await site({ userId: studentId, partnerId: P.mixed, source: "referral", qty: 1, status: "paid" });
  const r2 = await site({ userId: studentId, partnerId: P.mixed, source: "referral", qty: 2, status: "paid" });
  const r3 = await site({ userId: studentId, partnerId: P.mixed, source: "referral", qty: 1, status: "refunded" });
  await site({ userId: testBuyerId, partnerId: P.mixed, source: "referral", qty: 1, status: "paid" }); // owner's test buyer: left out, as in revenue
  await site({ userId: studentId, partnerId: P.mixed, source: "referral", qty: 1, status: "pending", method: "stripe" }); // failed card checkout
  await db.insert(s.commissions).values([
    { partnerId: P.mixed, orderId: r1.id, amountCents: 4000, status: "accrued" },
    { partnerId: P.mixed, orderId: r2.id, amountCents: 8000, status: "paid" },
    { partnerId: P.mixed, orderId: r3.id, amountCents: 4000, status: "reversed" },
  ] as never);

  // Name-only partner (no login): one paid link.
  const o1 = await link(P.nameOnly, 8, 28000);
  await pay(o1);

  // Older records with no partner id: never matched.
  await db.insert(s.bulkSales).values([
    { coachName: "Fictional Harbor Creators", accounts: 6, revenueCents: 168000, profitCents: 40000, soldAt: new Date("2026-12-05T12:00:00Z"), createdAt: new Date("2026-12-05T12:00:00Z") },
    { coachName: "fictional summit coaching", accounts: 4, revenueCents: 112000, profitCents: 30000, soldAt: new Date("2026-12-06T12:00:00Z"), createdAt: new Date("2026-12-06T12:00:00Z") },
    { coachName: "Walk in coach", accounts: 2, revenueCents: 56000, profitCents: 10000, soldAt: new Date("2026-12-07T12:00:00Z"), createdAt: new Date("2026-12-07T12:00:00Z") },
  ] as never);
  await db.insert(s.manualOrders).values({ customerName: "Fictional Orbit Studio", amountCents: 30000, soldAt: new Date("2026-12-08T12:00:00Z"), createdAt: new Date("2026-12-08T12:00:00Z") } as never);
  await site({ userId: studentId, partnerId: null, source: "referral", qty: 1, status: "paid" }); // referral with no partner stored
  await site({ userId: idleUserId, partnerId: null, source: "retail", qty: 1, status: "paid" }); // partner's own login, not attributed
}, 120000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
});

describe("Partner wholesale, referred sales and commission", () => {
  test("a partner with only payment links: paid only, every other state apart", async () => {
    const t = (await partnerAttribution(db, [P.links])).get(P.links)!;
    expect(t.wholesale.paid).toEqual({ orders: 2, accounts: 13, cents: 10 * 29000 + 3 * 30000 });
    expect(t.wholesale.paidLinks).toEqual(t.wholesale.paid);
    expect(t.wholesale.paidSite.orders).toBe(0);
    expect(t.wholesale.unpaid).toEqual({ orders: 1, accounts: 4, cents: 4 * 28000 });
    // Amount mismatch, plus the paid link with a review open.
    expect(t.wholesale.review).toEqual({ orders: 2, accounts: 6, cents: 5 * 28000 + 31000 });
    expect(t.wholesale.closed).toEqual({ orders: 2, accounts: 4, cents: 4 * 28000 });
    // a1 has 8 of 10 left, a2 all 3, and the paid order under review still owes its 1.
    expect(t.wholesale.toDeliver).toBe(8 + 3 + 1);
    expect(t.referred.paid.orders).toBe(0);
    expect(t.commission).toEqual({ owedCents: 0, paidOutCents: 0 });
  });

  test("a mixed partner keeps wholesale and referred apart; refunds add nothing", async () => {
    const t = (await partnerAttribution(db, [P.mixed])).get(P.mixed)!;
    expect(t.wholesale.paidLinks).toEqual({ orders: 1, accounts: 5, cents: 150000 });
    // Own order at partner price, plus the own order saved as a referral.
    expect(t.wholesale.paidSite).toEqual({ orders: 2, accounts: 5, cents: 200000 });
    expect(t.wholesale.paid).toEqual({ orders: 3, accounts: 10, cents: 350000 });
    expect(t.wholesale.refunded).toEqual({ orders: 1, accounts: 2, cents: 80000 });
    expect(t.wholesale.review.orders).toBe(1); // app payment to confirm
    // Test buyer and failed card checkout are not counted; refunded referral listed apart.
    expect(t.referred.paid).toEqual({ orders: 2, accounts: 3, cents: 120000 });
    expect(t.referred.refunded).toEqual({ orders: 1, accounts: 1, cents: 40000 });
    expect(t.commission).toEqual({ owedCents: 4000, paidOutCents: 8000 });
  });

  test("a name-only partner (no login) gets its payment link orders", async () => {
    const t = (await partnerAttribution(db, [P.nameOnly])).get(P.nameOnly)!;
    expect(t.wholesale.paid).toEqual({ orders: 1, accounts: 8, cents: 224000 });
    expect(t.wholesale.toDeliver).toBe(8);
  });

  test("a partner with nothing shows zeros, and a look-alike name gets nothing", async () => {
    const all = await partnerAttribution(db, [P.idle, P.lookalike]);
    for (const id of [P.idle, P.lookalike]) {
      expect(all.get(id)!.wholesale.paid.orders).toBe(0);
      expect(all.get(id)!.referred.paid.orders).toBe(0);
    }
  });

  test("no order is counted twice and every paid link order belongs to exactly one partner", async () => {
    const all = await partnerAttribution(db);
    const rows = await allOrderRows(db);
    const paidLinks = rows.filter((r) => r.type === "link" && r.group === "paid");
    const counted = [...all.values()].reduce((t, p) => t + p.wholesale.paidLinks.orders, 0);
    expect(counted).toBe(paidLinks.length);
    expect([...all.values()].reduce((t, p) => t + p.wholesale.paidLinks.cents, 0)).toBe(paidLinks.reduce((t, r) => t + r.amountCents, 0));
    // Hand entries are never attributed.
    expect(rows.filter((r) => r.type === "bulk" || r.type === "manual").every((r) => r.partnerId === null)).toBe(true);
  });
});

describe("Nothing else changes", () => {
  test("Overview and Finances totals are identical before and after, and nothing is written", async () => {
    const beforeMoney = await overviewMoney(db, windows());
    const beforeSupplier = financeTotals(await supplierFinance(db));
    const beforeRows = await rowCounts();
    await partnerAttribution(db);
    await attributionReview(db);
    await reconcilePartners(db);
    expect(await overviewMoney(db, windows())).toEqual(beforeMoney);
    expect(financeTotals(await supplierFinance(db))).toEqual(beforeSupplier);
    expect(await rowCounts()).toEqual(beforeRows);
  });

  test("recognised revenue for paid links = partner paid figures + paid under review", async () => {
    const r = await reconcilePartners(db);
    const g = r.global;
    expect(g.attributedPaidLinkOrders + g.paidUnderReviewOrders).toBe(g.recognisedPaidLinkOrders);
    expect(g.attributedPaidLinkCents + g.paidUnderReviewCents).toBe(g.recognisedPaidLinkCents);
    expect(g.paidUnderReviewOrders).toBe(1);
    expect(g.duplicateAttributions).toBe(0);
    expect(g.linkTotalMismatches).toBe(0);
  });
});

describe("Reconciliation", () => {
  test("partner totals match the order tables for every partner", async () => {
    const r = await reconcilePartners(db);
    expect(r.ok).toBe(true);
    expect(r.partners.every((p) => p.match)).toBe(true);
    expect(r.partners.map((p) => p.partnerId).sort()).toEqual([P.links, P.mixed, P.nameOnly].sort());
  });

  test("it prints ids, counts and cents only, never names or emails", async () => {
    const text = JSON.stringify(await reconcilePartners(db));
    for (const secret of ["Fictional", "example.test", "@", TEST_BUYER_EMAILS[0]]) expect(text).not.toContain(secret);
  });

  test("it runs inside a read-only transaction, where any write is refused", async () => {
    let ok = false;
    let writeRefused = false;
    await db
      .transaction(async (tx) => {
        await tx.execute(sql`set transaction read only`);
        ok = (await reconcilePartners(tx as unknown as Database)).ok;
        try {
          await tx.insert(s.partners).values({ businessName: "should fail" } as never);
        } catch {
          writeRefused = true;
        }
        throw new Error("rollback");
      })
      .catch(() => undefined);
    expect(ok).toBe(true);
    expect(writeRefused).toBe(true);
    expect((await db.select().from(s.partners).where(eq(s.partners.businessName, "should fail"))).length).toBe(0);
  });

  test("a mismatch is reported", async () => {
    // A paid link whose stored link total no longer equals the order's revenue.
    await db.update(s.bulkSales).set({ revenueCents: 1 }).where(eq(s.bulkSales.id, ids.a1));
    const r = await reconcilePartners(db);
    expect(r.global.linkTotalMismatches).toBe(1);
    await db.update(s.bulkSales).set({ revenueCents: 290000 }).where(eq(s.bulkSales.id, ids.a1));
    expect((await reconcilePartners(db)).ok).toBe(true);
  });
});

describe("Older records to check (dry run)", () => {
  test("lists candidates with a reason, never matches them", async () => {
    const before = await partnerAttribution(db);
    const c = await attributionReview(db);
    const reasons = c.map((x) => x.reason).sort();
    expect(reasons).toEqual(
      [
        "hand_bulk_name_matches_one", // Harbor
        "hand_bulk_name_matches_many", // summit: two partners contain the name
        "hand_bulk_no_partner",
        "manual_name_matches_partner",
        "site_bought_by_partner_login_unattributed",
        "site_source_without_partner",
        "site_partner_and_affiliate",
      ].sort(),
    );
    const harbor = c.find((x) => x.reason === "hand_bulk_name_matches_one")!;
    expect(harbor.possiblePartnerIds).toEqual([P.mixed]);
    expect(c.find((x) => x.reason === "hand_bulk_name_matches_many")!.possiblePartnerIds.sort()).toEqual([P.links, P.lookalike].sort());
    expect(c.find((x) => x.reason === "site_bought_by_partner_login_unattributed")!.possiblePartnerIds).toEqual([P.idle]);
    // Listing them changed no partner's figures.
    expect(await partnerAttribution(db)).toEqual(before);
  });

  test("name matching ignores case and punctuation and needs whole names", () => {
    const list = [
      { id: "a", businessName: "Summit Coaching" },
      { id: "b", businessName: "Summit Coaching West" },
      { id: "c", businessName: "Al" },
    ];
    expect(nameMatches("SUMMIT-coaching", list)).toEqual(["a", "b"]);
    expect(nameMatches("Summit Coaching West LLC", list)).toEqual(["a", "b"]);
    expect(nameMatches("Summitt", list)).toEqual([]);
    expect(nameMatches("Alpha", list)).toEqual([]);
  });
});
