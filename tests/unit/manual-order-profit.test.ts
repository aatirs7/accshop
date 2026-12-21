import { beforeAll, describe, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

/**
 * The $550 manual order: blank profit, typed profit and actual costs.
 * Fictional data on an in-memory database, saved through the real form
 * actions and read back through every place that reports profit.
 */
const h = vi.hoisted(() => ({ db: null as unknown, adminId: "" }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth-helpers", () => ({ requireAdmin: async () => ({ id: h.adminId }) }));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { addManualOrder, updateManualOrder } from "@/actions/admin/manual-orders";
import { assignStock, markAccountDelivered, recordReplacement, setUpSlots, slotsForParent } from "@/lib/inventory/slots";
import { datedOrderProfit, orderProfit, sumProfit, type OrderProfitInput } from "@/lib/finance/profit";
import { manualParent, manualTypedProfit, newOrders, orderReconciliation, slotOrderFinance, supplierFinance } from "@/lib/finance/reports";
import { overviewMoney } from "@/lib/admin/dashboard";

let db: Database;
let productId: string, supplierId: string, noCostSupplierId: string;
const blob = Buffer.from("synthetic");

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  h.adminId = (await db.insert(s.users).values({ email: "manual-admin@example.test", role: "admin" }).returning())[0].id;
  productId = (await db.insert(s.products).values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 55000, costCents: 21000 } as never).returning())[0].id;
  supplierId = (await db.insert(s.suppliers).values({ name: "Fictional supplier", defaultCostCents: 18000 } as never).returning())[0].id;
  noCostSupplierId = (await db.insert(s.suppliers).values({ name: "No cost set" } as never).returning())[0].id;
}, 60000);

const form = (f: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ customerName: "Fictional buyer", amount: "550", profit: "", soldOn: "2026-12-21", accounts: "1", supplierId: "", ...f })) fd.set(k, v);
  return fd;
};

async function add(f: Record<string, string> = {}) {
  const before = new Set((await db.select({ id: s.manualOrders.id }).from(s.manualOrders)).map((r) => r.id));
  expect((await addManualOrder(form(f))).ok).toBe(true);
  return (await db.select().from(s.manualOrders)).find((r) => !before.has(r.id))!;
}
const row = async (id: string) => (await db.select().from(s.manualOrders).where(eq(s.manualOrders.id, id)))[0];

/** The order's profit, after checking the order page, finance list and rollup all agree. */
async function profitOf(id: string) {
  const card = (await slotOrderFinance(db, "manual", [manualParent(await row(id))])).get(id)!;
  const dated = (await newOrders(db)).filter((o) => o.id === id);
  expect(dated).toHaveLength(1);
  expect(datedOrderProfit(dated[0])).toEqual(card);
  expect((await orderReconciliation(db, 500)).find((r) => r.id === id)!.profit).toEqual(card);
  const total = sumProfit(dated);
  expect([total.netContributionCents, total.grossMarginCents, total.cogsCents]).toEqual([card.netContributionCents, card.grossMarginCents, card.cogsCents]);
  return card;
}

async function stock(unitCostCents: number, qty = 1) {
  const rows = await db.insert(s.stockAccounts).values(Array.from({ length: qty }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved" as const, unitCostCents }))).returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}
async function assign(orderId: string, slotIndex: number, stockId: string) {
  const slots = await slotsForParent(db, "manual", orderId);
  await assignStock(db, { ref: { slotId: slots[slotIndex].id }, stockAccountId: stockId, actorUserId: h.adminId });
}

describe("blank profit", () => {
  test("$550, one account, $210 product cost: $340 estimated, never $550", async () => {
    const o = await add();
    expect([o.profitCents, o.profitEntered, o.accounts]).toEqual([0, false, 1]);
    const p = await profitOf(o.id);
    expect([p.cogsCents, p.grossMarginCents, p.netContributionCents, p.costBasis, p.reconciled]).toEqual([21000, 34000, 34000, "configured", false]);
  });
  test("the picked supplier's cost is used instead of the product's", async () => {
    const p = await profitOf((await add({ supplierId })).id);
    expect([p.cogsCents, p.netContributionCents]).toEqual([18000, 37000]);
  });
  test("three accounts: cost times three", async () => {
    const p = await profitOf((await add({ amount: "1500", accounts: "3" })).id);
    expect([p.unassignedUnits, p.cogsCents, p.netContributionCents]).toEqual([3, 63000, 87000]);
  });
  test("cost not known: counted in revenue, left out of profit, and said so", async () => {
    const o = await add({ supplierId: noCostSupplierId });
    const p = await profitOf(o.id);
    expect([p.costUnknown, p.costBasis, p.revenueCents, p.unresolvedCents, p.netContributionCents, p.reconciled]).toEqual([true, "unknown", 55000, 55000, 0, false]);
    // An entry from before accounts were recorded, left blank, is the same.
    const [old] = await db.insert(s.manualOrders).values({ customerName: "Fictional", amountCents: 55000, soldAt: new Date() }).returning();
    expect((await profitOf(old.id)).costBasis).toBe("unknown");
    await db.delete(s.manualOrders).where(eq(s.manualOrders.id, old.id));
    await db.delete(s.manualOrders).where(eq(s.manualOrders.id, o.id));
  });
});

describe("typed profit", () => {
  test("blank first, then $340 typed and saved: $340 after reload, everywhere", async () => {
    const o = await add();
    expect((await updateManualOrder(o.id, form({ profit: "340" }))).ok).toBe(true);
    const saved = await row(o.id);
    expect([saved.profitCents, saved.profitEntered, manualTypedProfit(saved)]).toEqual([34000, true, 34000]);
    const p = await profitOf(o.id);
    expect([p.cogsCents, p.netContributionCents, p.costBasis, p.enteredConflictCents]).toEqual([21000, 34000, "entered", null]);
  });
  test("the live order as it is stored today ($340, no account count) shows $340", async () => {
    const [o] = await db.insert(s.manualOrders).values({ customerName: "Fictional", amountCents: 55000, profitCents: 34000, soldAt: new Date("2026-12-21T12:00:00Z") }).returning();
    expect([o.profitEntered, o.accounts]).toEqual([null, null]);
    const p = await profitOf(o.id);
    expect([p.cogsCents, p.netContributionCents, p.costUnknown]).toEqual([21000, 34000, false]);
  });
  test("a typed profit other than the configured estimate is honoured, and $0 is a real zero", async () => {
    expect((await profitOf((await add({ profit: "300" })).id)).netContributionCents).toBe(30000);
    const zero = await add({ profit: "0" });
    expect(manualTypedProfit(await row(zero.id))).toBe(0);
    const p = await profitOf(zero.id);
    expect([p.costBasis, p.cogsCents, p.netContributionCents]).toEqual(["entered", 55000, 0]);
  });
  test("a typed profit above the sale amount is flagged, not turned into a negative cost", async () => {
    const p = await profitOf((await add({ profit: "600" })).id);
    expect([p.enteredConflictCents, p.costBasis, p.estimatedCostCents, p.netContributionCents]).toEqual([60000, "configured", 21000, 34000]);
  });
  test("a form that doesn't send accounts or supplier leaves them as they were", async () => {
    const o = await add({ accounts: "2", supplierId });
    const fd = form({});
    fd.delete("accounts");
    fd.delete("supplierId");
    expect((await updateManualOrder(o.id, fd)).ok).toBe(true);
    const after = await row(o.id);
    expect([after.accounts, after.supplierId]).toEqual([2, supplierId]);
    expect((await updateManualOrder(o.id, form({ accounts: "0" }))).ok).toBe(false);
    expect((await updateManualOrder(o.id, form({ supplierId: "nope" }))).ok).toBe(false);
  });
});

describe("actual costs", () => {
  test("a different actual cost supersedes the typed profit and the difference is shown", async () => {
    const o = await add({ profit: "340" });
    await setUpSlots(db, { kind: "manual", parentId: o.id, count: 1 });
    expect((await profitOf(o.id)).netContributionCents).toBe(34000);
    await assign(o.id, 0, (await stock(18000))[0]);
    const p = await profitOf(o.id);
    expect([p.actualCostCents, p.netContributionCents, p.reconciled, p.enteredConflictCents]).toEqual([18000, 37000, true, 34000]);
    // The typed figure itself is never rewritten.
    expect((await row(o.id)).profitCents).toBe(34000);
  });
  test("a matching actual cost confirms it with no warning", async () => {
    const o = await add({ profit: "340" });
    await setUpSlots(db, { kind: "manual", parentId: o.id, count: 1 });
    await assign(o.id, 0, (await stock(21000))[0]);
    const p = await profitOf(o.id);
    expect([p.netContributionCents, p.reconciled, p.enteredConflictCents]).toEqual([34000, true, null]);
  });
  test("partial: actual plus an estimate for the rest; a typed profit fills only the gap", async () => {
    const o = await add({ amount: "1100", accounts: "2" });
    await setUpSlots(db, { kind: "manual", parentId: o.id, count: 2 });
    await assign(o.id, 0, (await stock(18000))[0]);
    let p = await profitOf(o.id);
    expect([p.actualCostCents, p.estimatedCostCents, p.netContributionCents, p.reconciled]).toEqual([18000, 21000, 71000, false]);
    await updateManualOrder(o.id, form({ amount: "1100", accounts: "2", profit: "700" }));
    p = await profitOf(o.id);
    expect([p.actualCostCents, p.estimatedCostCents, p.netContributionCents, p.costBasis]).toEqual([18000, 22000, 70000, "entered"]);
    // No room left for the second account: the costs are used and it is flagged.
    await updateManualOrder(o.id, form({ amount: "1100", accounts: "2", profit: "920" }));
    p = await profitOf(o.id);
    expect([p.estimatedCostCents, p.netContributionCents, p.enteredConflictCents]).toEqual([21000, 71000, 92000]);
  });
  test("fewer slots than accounts sold: the missing ones are still costed", async () => {
    const o = await add({ amount: "1650", accounts: "3" });
    await setUpSlots(db, { kind: "manual", parentId: o.id, count: 1 });
    expect((await profitOf(o.id)).cogsCents).toBe(63000);
  });
  test("a replacement comes off once, on top of the typed profit, and again once costs are actual", async () => {
    const o = await add({ amount: "1100", accounts: "2", profit: "680" });
    await setUpSlots(db, { kind: "manual", parentId: o.id, count: 2 });
    await assign(o.id, 0, (await stock(21000))[0]);
    const [first] = await slotsForParent(db, "manual", o.id);
    await markAccountDelivered(db, { ref: { slotId: first.id }, at: new Date("2026-12-21T15:00:00Z") });
    expect((await recordReplacement(db, { original: { slotId: first.id }, stockAccountId: (await stock(20000))[0], actorUserId: h.adminId })).ok).toBe(true);
    let p = await profitOf(o.id);
    expect([p.grossMarginCents, p.replacementCostCents, p.netContributionCents]).toEqual([68000, 20000, 48000]);
    const second = (await slotsForParent(db, "manual", o.id)).findIndex((x) => !x.replacesSlotId && !x.stockAccountId);
    await assign(o.id, second, (await stock(21000))[0]);
    p = await profitOf(o.id);
    expect([p.reconciled, p.grossMarginCents, p.replacementCostCents, p.netContributionCents, p.enteredConflictCents]).toEqual([true, 68000, 20000, 48000, null]);
  });
});

describe("the calculation", () => {
  const base: OrderProfitInput = { revenueCents: 55000, accountCosts: [null], estimateCents: 21000, replacementCostCents: 0, pendingReplacements: 0, refundCents: 0, commissionCents: 0 };
  test("refund, commission and replacement are each taken off a typed profit once", () => {
    const p = orderProfit({ ...base, enteredGrossCents: 34000, replacementCostCents: 18000, commissionCents: 2500, refundCents: 5000 });
    expect([p.grossMarginCents, p.netContributionCents]).toEqual([34000, 8500]);
  });
  test("a replacement waiting with no known cost is flagged, not counted as free", () => {
    const p = orderProfit({ ...base, accountCosts: [21000], estimateCents: null, pendingReplacements: 1 });
    expect([p.costUnknown, p.reconciled]).toEqual([true, false]);
  });
  test("a typed profit counts only in the window of the sale", () => {
    const o = { kind: "manual" as const, id: "x", label: "", href: "", saleAt: new Date("2026-12-21T12:00:00Z"), accountsSold: 0, typedProfitCents: 34000, typedIsProvisional: true, status: "Manual", ...base, replacements: [{ at: new Date("2026-12-28T12:00:00Z"), cents: 18000 }] };
    const day = (d: string) => new Date(`2026-12-${d}T00:00:00Z`);
    expect(datedOrderProfit(o, { from: day("21"), to: day("22") }).netContributionCents).toBe(34000);
    expect(datedOrderProfit(o, { from: day("28"), to: day("29") }).netContributionCents).toBe(-18000);
    expect(datedOrderProfit(o).netContributionCents).toBe(16000);
  });
});

test("Overview totals equal the orders added up, and supplier figures only count assigned stock", async () => {
  const all = await newOrders(db);
  const sum = all.reduce((t, o) => t + datedOrderProfit(o).netContributionCents, 0);
  const [ov] = await overviewMoney(db, [{}]);
  expect(ov.contributionCents).toBe(sum);
  const actual = all.reduce((t, o) => t + datedOrderProfit(o).actualCostCents + datedOrderProfit(o).replacementCostCents, 0);
  const sup = (await supplierFinance(db)).find((x) => x.supplierId === supplierId)!;
  expect(sup.assignedCostCents).toBe(actual);
});
