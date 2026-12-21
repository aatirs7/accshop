import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database for everything, including the Overview's
// reporting queries that read the shared `db`. Nothing real is touched.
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
import { formatMoney } from "@/lib/format";
import { assignStock, markAccountDelivered, recordReplacement, replaceForClaim, setUpSlots, slotsForParent } from "@/lib/inventory/slots";
import { createPurchaseOrder, markOrdered, recordPayment } from "@/lib/purchasing/store";
import {
  bulkSalesSummary,
  legacyTotals,
  manualOrdersSummary,
  replacementsSummary,
  revenueSummary,
  type DateRange,
} from "@/lib/db/queries/reporting";
import { NEW_ORDERS_FROM, newOrderTotals, newOrders, orderReconciliation, retailOrderFinance, slotOrderFinance } from "@/lib/finance/reports";
import { basisLabel, datedOrderProfit, overviewProfit, sumProfit, type DateWindow } from "@/lib/finance/profit";

/**
 * Overview profit reconciled with the order pages and Supplier finance.
 * Fictional buyers, suppliers and placeholder accounts on an in-memory
 * database. Each check records the Overview figure before this change (the
 * old formula: site margin plus typed profit minus every replacement) and
 * after it. Set OVERVIEW_OUT=<file> to save the evidence.
 */

let db: Database;
let adminId: string, buyerId: string, testBuyerId: string, demoBuyerId: string, productId: string, supplierId: string;
let seq = 0;
const blob = Buffer.from("synthetic");
const evidence: { scenario: string; check: string; before: string; after: string; expected: string; pass: boolean }[] = [];

const NEW_CREATED = new Date("2026-12-18T12:00:00Z");
const OLD_CREATED = new Date("2026-12-01T12:00:00Z");
const day = (d: string) => new Date(`${d}T15:00:00Z`);
const win = (from: string, to: string): DateWindow => ({ from: new Date(`${from}T00:00:00Z`), to: new Date(`${to}T00:00:00Z`) });

function record(scenario: string, check: string, expected: number | string | boolean, after: number | string | boolean, before?: number | string | boolean, money = true) {
  const f = (v: number | string | boolean | undefined) => (v === undefined ? "n/a" : typeof v === "number" && money ? formatMoney(v) : String(v));
  evidence.push({ scenario, check, before: f(before), after: f(after), expected: f(expected), pass: after === expected });
  expect(after).toBe(expected);
}

/** The Overview after this change, for a window. */
async function overview(w: DateWindow = {}) {
  const legacy = await legacyTotals({ ...w, createdBefore: NEW_ORDERS_FROM });
  return overviewProfit(legacy, sumProfit(await newOrders(db), w));
}

/** The Overview before this change: every order through the old formula. */
async function oldOverview(w: DateRange = {}) {
  const [site, bulk, manual, repl] = await Promise.all([revenueSummary(w), bulkSalesSummary(w), manualOrdersSummary(w), replacementsSummary(w)]);
  return {
    revenueCents: site.revenueCents + bulk.revenueCents + manual.amountCents,
    profitCents: site.marginCents + bulk.profitCents + manual.profitCents - repl.costCents,
  };
}

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const ins = async (email: string, role?: string) => (await db.insert(s.users).values({ email, ...(role ? { role } : {}) } as never).returning())[0].id;
  adminId = await ins("overview-admin@example.test", "admin");
  buyerId = await ins("overview-buyer@example.test");
  testBuyerId = await ins("aashirsiddiqui13@gmail.com");
  demoBuyerId = await ins("demo.customer@example.com");
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  supplierId = (await db.insert(s.suppliers).values({ name: "Fictional supplier" } as never).returning())[0].id;
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
  if (process.env.OVERVIEW_OUT) writeFileSync(process.env.OVERVIEW_OUT, JSON.stringify(evidence, null, 1));
});

async function stock(qty: number, unitCostCents = 21000) {
  const rows = await db
    .insert(s.stockAccounts)
    .values(Array.from({ length: qty }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved" as const, unitCostCents })))
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}

async function siteOrder(opts: { qty: number; at: Date; created?: Date; userId?: string; status?: "paid" | "refunded"; costs?: (number | null)[] }) {
  const [o] = await db
    .insert(s.orders)
    .values({
      orderCode: `OVP${++seq}`,
      userId: opts.userId ?? buyerId,
      productId,
      quantity: opts.qty,
      unitPriceCents: 50000,
      totalCents: 50000 * opts.qty,
      paymentMethod: "zelle",
      paymentStatus: opts.status ?? "paid",
      paidAt: opts.at,
      createdAt: opts.created ?? NEW_CREATED,
    } as never)
    .returning();
  const ds = await db
    .insert(s.deliverables)
    .values(Array.from({ length: opts.qty }, (_, i) => ({ orderId: o.id, costCents: opts.costs?.[i] ?? null })))
    .returning();
  return { o, ds };
}

/** A five-unit sale at $500 each, every account assigned at $210. */
async function fiveUnitSale(kind: "retail" | "manual" | "bulk", at: Date, typed = 77700) {
  const ids = await stock(5);
  if (kind === "retail") {
    const { o, ds } = await siteOrder({ qty: 5, at });
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { deliverableId: ds[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    return { id: o.id, refs: ds.map((d) => ({ deliverableId: d.id })), ds, o };
  }
  const parentId =
    kind === "bulk"
      ? (await db.insert(s.bulkSales).values({ coachName: "Fictional coach", accounts: 5, revenueCents: 250000, profitCents: typed, soldAt: at, createdAt: NEW_CREATED } as never).returning())[0].id
      : (await db.insert(s.manualOrders).values({ customerName: "Fictional buyer", amountCents: 250000, profitCents: typed, soldAt: at, createdAt: NEW_CREATED } as never).returning())[0].id;
  await setUpSlots(db, { kind, parentId, count: 5 });
  const slots = await slotsForParent(db, kind, parentId);
  for (let i = 0; i < 5; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
  return { id: parentId, refs: slots.map((x) => ({ slotId: x.id })), ds: [], o: null };
}

// Legacy figures captured before any newer order exists.
let legacyBefore: { all: Awaited<ReturnType<typeof oldOverview>>; dec: Awaited<ReturnType<typeof oldOverview>> };
let legacySnapshot: string;
const DEC = win("2026-12-01", "2026-12-11");

describe("0. older orders: historical totals", () => {
  test("legacy site, manual and bulk orders and replacements, before any newer order", async () => {
    const S = "0 legacy baseline";
    const { ds } = await siteOrder({ qty: 2, at: day("2026-12-01"), created: OLD_CREATED, costs: [17500, null] });
    await db.insert(s.bulkSales).values({ coachName: "Old coach", accounts: 3, revenueCents: 120000, profitCents: 30000, soldAt: day("2026-12-02"), createdAt: OLD_CREATED } as never);
    await db.insert(s.manualOrders).values({ customerName: "Old buyer", amountCents: 45000, profitCents: 10000, soldAt: day("2026-12-03"), createdAt: OLD_CREATED } as never);
    await db.insert(s.replacements).values({ accounts: 1, costCents: 18000, replacedAt: day("2026-12-04"), notes: "old flat entry" });
    // A replacement charged from inventory on an older order stays legacy.
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: day("2026-12-02") });
    const [rep] = await stock(1, 20000);
    expect((await recordReplacement(db, { original: { deliverableId: ds[0].id }, stockAccountId: rep, actorUserId: adminId })).ok).toBe(true);
    await db.update(s.replacements).set({ replacedAt: day("2026-12-05") }).where(eq(s.replacements.stockAccountId, rep));

    legacyBefore = { all: await oldOverview(), dec: await oldOverview(DEC) };
    legacySnapshot = JSON.stringify(
      await Promise.all([db.select().from(s.orders), db.select().from(s.bulkSales), db.select().from(s.manualOrders), db.select().from(s.replacements)]),
    );
    // 100,000 - (17,500 + 18,000) + 30,000 + 10,000 - 18,000 - 20,000
    record(S, "legacy profit, all time, old formula", 66500, legacyBefore.all.profitCents);
    const now = await overview();
    record(S, "legacy profit, all time, new Overview", legacyBefore.all.profitCents, now.contributionCents, legacyBefore.all.profitCents);
    record(S, "revenue, all time", legacyBefore.all.revenueCents, now.revenueCents, legacyBefore.all.revenueCents);
    record(S, "label with only older orders", "Legacy (typed)", now.basis);
  });
});

describe("1. five-unit sale at $500, stock at $210", () => {
  const days = { retail: "2027-01-04", manual: "2027-01-05", bulk: "2027-01-06" } as const;
  for (const kind of ["retail", "manual", "bulk"] as const) {
    test(`${kind}: Overview, order page and Supplier finance agree`, async () => {
      const S = `1 sale (${kind === "retail" ? "site" : kind})`;
      const d = days[kind];
      const sale = await fiveUnitSale(kind, day(d));
      const w = win(d, d.replace(/\d\d$/, (x) => String(Number(x) + 1).padStart(2, "0")));
      const before = await oldOverview(w);
      const after = await overview(w);
      record(S, "revenue", 250000, after.revenueCents, before.revenueCents);
      record(S, "stock cost, actual", 105000, after.fresh.actualCostCents);
      record(S, "gross margin", 145000, after.fresh.grossMarginCents);
      record(S, "contribution on Overview", 145000, after.contributionCents, before.profitCents);
      record(S, "label", "Reconciled", after.basis);
      const card =
        kind === "retail"
          ? (await retailOrderFinance(db, [sale.id])).get(sale.id)!.profit
          : (await slotOrderFinance(db, kind, [{ id: sale.id, revenueCents: 250000, accounts: kind === "bulk" ? 5 : null }])).get(sale.id)!;
      record(S, "order Profit card contribution", 145000, card.netContributionCents);
      const row = (await orderReconciliation(db, 500)).find((r) => r.id === sale.id)!;
      record(S, "Supplier finance order row contribution", 145000, row.profit!.netContributionCents);
      if (kind !== "retail") record(S, "typed profit kept for reference", 77700, row.typedProfitCents!);
    });
  }
});

describe("2. estimated partial assignment", () => {
  test("bulk of 5, only 3 assigned: 2 estimated at the $180 default, labelled Estimated", async () => {
    const S = "2 partial assignment";
    const [b] = await db
      .insert(s.bulkSales)
      .values({ coachName: "Partial coach", accounts: 5, revenueCents: 250000, profitCents: 100000, soldAt: day("2027-01-08"), createdAt: NEW_CREATED } as never)
      .returning();
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 5 });
    const slots = await slotsForParent(db, "bulk", b.id);
    const ids = await stock(3);
    for (let i = 0; i < 3; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    const w = win("2027-01-08", "2027-01-09");
    const before = await oldOverview(w);
    const after = await overview(w);
    record(S, "stock cost, actual (3 assigned)", 63000, after.fresh.actualCostCents);
    record(S, "stock cost, estimated (2 not assigned)", 36000, after.fresh.estimatedCostCents);
    record(S, "gross margin", 151000, after.fresh.grossMarginCents);
    record(S, "contribution", 151000, after.contributionCents, before.profitCents);
    record(S, "label", "Estimated", after.basis);
    // Once the last two are assigned it becomes Reconciled at the actual cost.
    const more = await stock(2);
    for (let i = 0; i < 2; i++) await assignStock(db, { ref: { slotId: slots[3 + i].id }, stockAccountId: more[i], actorUserId: adminId });
    const done = await overview(w);
    record(S, "after the last two are assigned: contribution", 145000, done.contributionCents);
    record(S, "after the last two are assigned: label", "Reconciled", done.basis);
  });
});

describe("3. one paid replacement recorded through two paths, counted once", () => {
  test("Overview first then claim, and claim first then Overview, each charged once; later period rule", async () => {
    const S = "3 replacement two paths";
    const sale = await fiveUnitSale("retail", day("2027-01-10"));
    const orderId = sale.o!.id;
    await markAccountDelivered(db, { ref: sale.refs[0], at: day("2027-01-11") });
    await markAccountDelivered(db, { ref: sale.refs[1], at: day("2027-01-11") });

    // Account 1: replaced from the Overview, then the warranty claim is approved.
    const [r1] = await stock(1);
    expect((await recordReplacement(db, { original: sale.refs[0], stockAccountId: r1, actorUserId: adminId })).ok).toBe(true);
    const claim1 = await db.transaction((tx) => replaceForClaim(tx, { deliverableId: sale.ds[0].id, orderId }));
    record(S, "claim after Overview links, creates nothing", false, claim1.created);

    // Account 2: claim approved first (waits for stock, estimated), then stock assigned, then Overview tried.
    const claim2 = await db.transaction((tx) => replaceForClaim(tx, { deliverableId: sale.ds[1].id, orderId }));
    await db.update(s.deliverables).set({ createdAt: day("2027-01-15") }).where(eq(s.deliverables.id, claim2.replacementDeliverableId));
    const waiting = await overview();
    record(S, "while waiting for stock: estimated replacement", 18000, waiting.fresh.estimatedReplacementCents);
    record(S, "while waiting for stock: label", "Mixed: Legacy (typed) and Estimated", waiting.basis);
    const [r2, r3] = await stock(2);
    expect((await assignStock(db, { ref: { deliverableId: claim2.replacementDeliverableId }, stockAccountId: r2, actorUserId: adminId })).ok).toBe(true);
    const again = await recordReplacement(db, { original: sale.refs[1], stockAccountId: r3, actorUserId: adminId });
    record(S, "Overview replacement after claim refused", false, again.ok);

    const charges = (await db.select().from(s.replacements)).filter((r) => r.stockAccountId === r1 || r.stockAccountId === r2 || r.stockAccountId === r3);
    record(S, "ledger rows for the two replaced accounts", 2, charges.length, undefined, false);
    // Both charged later, on Jan 15.
    for (const c of charges) await db.update(s.replacements).set({ replacedAt: day("2027-01-15") }).where(eq(s.replacements.id, c.id));

    const saleWin = win("2027-01-10", "2027-01-11");
    const repWin = win("2027-01-15", "2027-01-16");
    const both = win("2027-01-10", "2027-01-16");
    const [bSale, bRep, bBoth] = [await oldOverview(saleWin), await oldOverview(repWin), await oldOverview(both)];
    const [aSale, aRep, aBoth] = [await overview(saleWin), await overview(repWin), await overview(both)];
    record(S, "sale period contribution", 145000, aSale.contributionCents, bSale.profitCents);
    record(S, "replacement period contribution", -42000, aRep.contributionCents, bRep.profitCents);
    record(S, "replacement period revenue", 0, aRep.revenueCents, bRep.revenueCents);
    record(S, "both periods together", 103000, aBoth.contributionCents, bBoth.profitCents);
    const card = (await retailOrderFinance(db, [orderId])).get(orderId)!.profit;
    record(S, "order Profit card: replacement cost", 42000, card.replacementCostCents);
    record(S, "order Profit card: contribution", 103000, card.netContributionCents);
    record(S, "order Profit card: stock cost unchanged", 105000, card.cogsCents);
  });
});

describe("4. zero-cost replacement", () => {
  test("supplier-funded replacement costs $0 and is recorded once", async () => {
    const S = "4 zero-cost replacement";
    const sale = await fiveUnitSale("bulk", day("2027-01-20"), 50000);
    await markAccountDelivered(db, { ref: sale.refs[2], at: day("2027-01-20") });
    const [free] = await stock(1, 0);
    expect((await recordReplacement(db, { original: sale.refs[2], stockAccountId: free, actorUserId: adminId })).ok).toBe(true);
    await db.update(s.replacements).set({ replacedAt: day("2027-01-20") }).where(eq(s.replacements.stockAccountId, free));
    const w = win("2027-01-20", "2027-01-21");
    const before = await oldOverview(w);
    const after = await overview(w);
    record(S, "replacement cost", 0, after.fresh.replacementCostCents);
    record(S, "contribution", 145000, after.contributionCents, before.profitCents);
    record(S, "ledger rows", 1, (await db.select().from(s.replacements)).filter((r) => r.stockAccountId === free).length, undefined, false);
    record(S, "label", "Reconciled", after.basis);
  });
});

describe("5. commissions and refunds", () => {
  test("recorded commissions and a refund come off contribution once; gross margin kept", async () => {
    const S = "5 commissions and refunds";
    const ids = await stock(2);
    const paid = await siteOrder({ qty: 1, at: day("2027-01-25") });
    await assignStock(db, { ref: { deliverableId: paid.ds[0].id }, stockAccountId: ids[0], actorUserId: adminId });
    const [partnerUser] = await db.insert(s.users).values({ email: "partner@example.test" } as never).returning();
    const [partner] = await db.insert(s.partners).values({ userId: partnerUser.id, businessName: "Fictional partner" } as never).returning();
    await db.insert(s.commissions).values({ partnerId: partner.id, orderId: paid.o.id, amountCents: 5000, status: "paid" } as never);
    const [affUser] = await db.insert(s.users).values({ email: "affiliate@example.test" } as never).returning();
    const [aff] = await db.insert(s.affiliates).values({ userId: affUser.id, code: "FICTAFF" } as never).returning();
    await db.insert(s.affiliateCommissions).values({ affiliateId: aff.id, orderId: paid.o.id, amountCents: 2500, status: "paid" } as never);
    const refunded = await siteOrder({ qty: 1, at: day("2027-01-26"), status: "refunded" });
    // The refund reversed its affiliate commission: a reversed commission is not a cost.
    await db.insert(s.affiliateCommissions).values({ affiliateId: aff.id, orderId: refunded.o.id, amountCents: 2500, status: "reversed" } as never);
    await db.update(s.deliverables).set({ supplierId, costCents: 21000 }).where(eq(s.deliverables.id, refunded.ds[0].id));

    const w = win("2027-01-25", "2027-01-27");
    const before = await oldOverview(w);
    const after = await overview(w);
    record(S, "revenue after refunds", 50000, after.revenueCents, before.revenueCents);
    record(S, "refunds", 50000, after.fresh.refundCents);
    record(S, "commissions recorded (reversed left out)", 7500, after.fresh.commissionCents);
    record(S, "gross margin (both orders)", 58000, after.fresh.grossMarginCents);
    // 58,000 - 50,000 refund - 7,500 commissions
    record(S, "contribution", 500, after.contributionCents, before.profitCents);
    const cards = await retailOrderFinance(db, [paid.o.id, refunded.o.id]);
    record(S, "paid order Profit card contribution", 21500, cards.get(paid.o.id)!.profit.netContributionCents);
    record(S, "refunded order Profit card contribution", -21000, cards.get(refunded.o.id)!.profit.netContributionCents);
    // Refund and commissions sit on the sale day, so a later window has none of it.
    const later = await overview(win("2027-01-27", "2027-02-01"));
    record(S, "later window: refunds", 0, later.fresh.refundCents);
  });
});

describe("6. practice, demo and test entries left out", () => {
  test("test-buyer and demo-buyer orders and a practice purchase order change nothing", async () => {
    const S = "6 exclusions";
    const w = win("2027-01-28", "2027-01-29");
    const allBefore = await overview();
    const ids = await stock(2);
    const t = await siteOrder({ qty: 1, at: day("2027-01-28"), userId: testBuyerId });
    const d = await siteOrder({ qty: 1, at: day("2027-01-28"), userId: demoBuyerId });
    await assignStock(db, { ref: { deliverableId: t.ds[0].id }, stockAccountId: ids[0], actorUserId: adminId });
    await assignStock(db, { ref: { deliverableId: d.ds[0].id }, stockAccountId: ids[1], actorUserId: adminId });
    // A replacement on the test order is left out too.
    await markAccountDelivered(db, { ref: { deliverableId: t.ds[0].id }, at: day("2027-01-28") });
    const [r] = await stock(1);
    await recordReplacement(db, { original: { deliverableId: t.ds[0].id }, stockAccountId: r, actorUserId: adminId });
    await db.update(s.replacements).set({ replacedAt: day("2027-01-28") }).where(eq(s.replacements.stockAccountId, r));
    const po = await createPurchaseOrder(db, { supplierId, units: 5, unitPriceCents: 21000, paymentTerms: "prepay", expectedOn: null, notes: "practice", isTest: true, actorUserId: adminId });
    if (!po.ok) throw new Error(po.error);
    await markOrdered(db, po.id, adminId);
    await recordPayment(db, { supplierId, purchaseOrderId: po.id, kind: "advance", amountCents: 105000, method: null, reference: null, paidOn: "2027-01-28", note: null, actorUserId: adminId });

    const before = await oldOverview(w);
    const after = await overview(w);
    record(S, "window revenue", 0, after.revenueCents, before.revenueCents);
    record(S, "window contribution", 0, after.contributionCents, before.profitCents);
    record(S, "window label", "No orders", after.basis);
    const allAfter = await overview();
    record(S, "all-time contribution unchanged", allBefore.contributionCents, allAfter.contributionCents);
    record(S, "all-time revenue unchanged", allBefore.revenueCents, allAfter.revenueCents);
  });
});

describe("7. one calculation everywhere, history untouched", () => {
  test("Overview newer-order totals equal the sum of order Profit cards and Supplier finance rows", async () => {
    const S = "7 consistency";
    const fresh = await newOrders(db);
    const overviewAll = sumProfit(fresh);
    let cards = 0;
    for (const o of fresh) {
      const p =
        o.kind === "retail"
          ? (await retailOrderFinance(db, [o.id])).get(o.id)!.profit
          : (await slotOrderFinance(db, o.kind, [{ id: o.id, revenueCents: o.revenueCents, accounts: o.kind === "bulk" ? o.accountsSold : null, typedProfitCents: o.typedProfitCents }])).get(o.id)!;
      expect(p).toEqual(datedOrderProfit(o));
      cards += p.netContributionCents;
    }
    const rows = (await orderReconciliation(db, 500)).filter((r) => r.profit);
    const finance = rows.reduce((t, r) => t + r.profit!.netContributionCents, 0);
    record(S, "newer orders on Overview", cards, overviewAll.netContributionCents);
    record(S, "newer orders on Supplier finance", cards, finance);
    record(S, "Supplier finance totals helper", cards, (await newOrderTotals(db)).netContributionCents);
    record(S, "newer orders counted", 8, fresh.length, undefined, false);
  });

  test("older orders: historical totals and records unchanged", async () => {
    const S = "7 history";
    const decNow = await overview(DEC);
    record(S, "Dec 1 to 10 contribution", legacyBefore.dec.profitCents, decNow.contributionCents, legacyBefore.dec.profitCents);
    record(S, "Dec 1 to 10 revenue", legacyBefore.dec.revenueCents, decNow.revenueCents, legacyBefore.dec.revenueCents);
    const all = await overview();
    record(S, "all-time legacy profit", legacyBefore.all.profitCents, all.legacyProfitCents, legacyBefore.all.profitCents);
    record(S, "all-time label", "Mixed: Legacy (typed) and Reconciled", all.basis);
    const old = await oldOverview();
    record(S, "all-time contribution (old formula before, new after)", all.legacyProfitCents + all.fresh.netContributionCents, all.contributionCents, old.profitCents);
    const legacyRows = JSON.parse(legacySnapshot) as { id: string }[][];
    const nowRows = await Promise.all([db.select().from(s.orders), db.select().from(s.bulkSales), db.select().from(s.manualOrders), db.select().from(s.replacements)]);
    const unchanged = legacyRows.every((set, i) => set.every((row) => JSON.stringify(nowRows[i].find((x) => x.id === row.id)) === JSON.stringify(row)));
    record(S, "older order and replacement records unchanged", true, unchanged);
  });

  test("labels", () => {
    expect(basisLabel({ legacy: true, fresh: true, estimated: true })).toBe("Mixed: Legacy (typed) and Estimated");
    expect(basisLabel({ legacy: false, fresh: true, estimated: false })).toBe("Reconciled");
  });
});
