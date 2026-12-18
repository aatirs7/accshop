import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { assignStock, markAccountDelivered, recordReplacement, setUpSlots, slotsForParent } from "@/lib/inventory/slots";
import { orderProfit, rate } from "@/lib/finance/profit";
import {
  lowStock,
  orderReconciliation,
  retailOrderFinance,
  setLowStockThreshold,
  slotOrderFinance,
  supplierFinance,
} from "@/lib/finance/reports";
import { createPurchaseOrder, markOrdered, recordPayment, recordReceipt } from "@/lib/purchasing/store";

// Fictional data on an in-memory database only.
let db: Database;
let adminId: string, buyerId: string, testBuyerId: string, productId: string;
const blob = Buffer.from("synthetic");
let n = 0;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "finance-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [b] = await db.insert(s.users).values({ email: "buyer@example.test" }).returning();
  buyerId = b.id;
  // The owner's test-buyer address is excluded from every figure.
  const [t] = await db.insert(s.users).values({ email: "aashirsiddiqui13@gmail.com" }).returning();
  testBuyerId = t.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
}, 60000);

async function supplier(name: string) {
  const [sup] = await db.insert(s.suppliers).values({ name } as never).returning();
  return sup.id;
}

async function stock(supplierId: string, qty: number, unitCostCents: number | null = 21000) {
  const rows = await db
    .insert(s.stockAccounts)
    .values(Array.from({ length: qty }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved" as const, unitCostCents })))
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}

async function bulkOrder(accounts: number, revenueCents: number, profitCents = 0, createdAt?: Date) {
  const [b] = await db
    .insert(s.bulkSales)
    .values({ coachName: "Fictional coach", accounts, revenueCents, profitCents, soldAt: createdAt ?? new Date(), ...(createdAt ? { createdAt } : {}) } as never)
    .returning();
  return b;
}

async function siteOrder(quantity: number, unit: number, userId = buyerId, status: "paid" | "refunded" = "paid") {
  n += 1;
  const [o] = await db
    .insert(s.orders)
    .values({ orderCode: `FIN${n}`, userId, productId, quantity, unitPriceCents: unit, totalCents: unit * quantity, paymentMethod: "zelle", paymentStatus: status, paidAt: new Date() } as never)
    .returning();
  const ds = await db.insert(s.deliverables).values(Array.from({ length: quantity }, () => ({ orderId: o.id }))).returning();
  return { o, ds };
}

const at = new Date("2026-12-18T15:00:00Z");

describe("five units at $500, stock at $210", () => {
  test("bulk: $2,500 revenue, $1,050 COGS, $1,450 margin; one paid $210 replacement gives $1,240, once", async () => {
    const sup = await supplier("Supplier A");
    const b = await bulkOrder(5, 250000, 99999);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 5 });
    const slots = await slotsForParent(db, "bulk", b.id);
    const ids = await stock(sup, 5);
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    let p = (await slotOrderFinance(db, "bulk", [{ id: b.id, revenueCents: 250000, accounts: 5 }])).get(b.id)!;
    expect([p.revenueCents, p.cogsCents, p.grossMarginCents, p.netContributionCents, p.reconciled]).toEqual([250000, 105000, 145000, 145000, true]);

    await markAccountDelivered(db, { ref: { slotId: slots[0].id }, at });
    const [rep, other] = await stock(sup, 2);
    expect((await recordReplacement(db, { original: { slotId: slots[0].id }, stockAccountId: rep, actorUserId: adminId })).ok).toBe(true);
    // A second replacement of the same account is refused: nothing doubles.
    expect((await recordReplacement(db, { original: { slotId: slots[0].id }, stockAccountId: other, actorUserId: adminId })).ok).toBe(false);
    p = (await slotOrderFinance(db, "bulk", [{ id: b.id, revenueCents: 250000, accounts: 5 }])).get(b.id)!;
    expect(p.cogsCents).toBe(105000);
    expect(p.grossMarginCents).toBe(145000);
    expect(p.replacementCostCents).toBe(21000);
    expect(p.netContributionCents).toBe(124000);
    // The typed profit stays exactly as typed.
    const [after] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, b.id));
    expect(after.profitCents).toBe(99999);
  });

  test("site order: same figures; manual order: same figures", async () => {
    const sup = await supplier("Supplier B");
    const { o, ds } = await siteOrder(5, 50000);
    const ids = await stock(sup, 5);
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { deliverableId: ds[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    const r = (await retailOrderFinance(db, [o.id])).get(o.id)!;
    expect([r.profit.revenueCents, r.profit.cogsCents, r.profit.grossMarginCents, r.legacy]).toEqual([250000, 105000, 145000, false]);
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at });
    const [rep] = await stock(sup, 1);
    await recordReplacement(db, { original: { deliverableId: ds[0].id }, stockAccountId: rep, actorUserId: adminId });
    const r2 = (await retailOrderFinance(db, [o.id])).get(o.id)!;
    expect([r2.profit.cogsCents, r2.profit.replacementCostCents, r2.profit.netContributionCents]).toEqual([105000, 21000, 124000]);

    const [m] = await db.insert(s.manualOrders).values({ customerName: "Fictional buyer", amountCents: 250000, profitCents: 0, soldAt: new Date() }).returning();
    await setUpSlots(db, { kind: "manual", parentId: m.id, count: 5 });
    const ms = await slotsForParent(db, "manual", m.id);
    const mids = await stock(sup, 5);
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { slotId: ms[i].id }, stockAccountId: mids[i], actorUserId: adminId });
    const mp = (await slotOrderFinance(db, "manual", [{ id: m.id, revenueCents: 250000, accounts: null }])).get(m.id)!;
    expect([mp.cogsCents, mp.grossMarginCents]).toEqual([105000, 145000]);
  });

  test("zero-cost supplier-funded replacement: no extra cost, nothing duplicated, history unchanged", async () => {
    const sup = await supplier("Supplier C");
    const b = await bulkOrder(5, 250000, 1234);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 5 });
    const slots = await slotsForParent(db, "bulk", b.id);
    const ids = await stock(sup, 5);
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    await markAccountDelivered(db, { ref: { slotId: slots[2].id }, at });
    const before = await db.select().from(s.accountSlots).where(eq(s.accountSlots.bulkSaleId, b.id));
    const [free] = await stock(sup, 1, 0);
    expect((await recordReplacement(db, { original: { slotId: slots[2].id }, stockAccountId: free, actorUserId: adminId })).ok).toBe(true);
    const p = (await slotOrderFinance(db, "bulk", [{ id: b.id, revenueCents: 250000, accounts: 5 }])).get(b.id)!;
    expect([p.cogsCents, p.replacementCostCents, p.grossMarginCents, p.netContributionCents]).toEqual([105000, 0, 145000, 145000]);
    const charges = (await db.select().from(s.replacements)).filter((r) => r.stockAccountId === free);
    expect(charges).toHaveLength(1);
    expect(charges[0].costCents).toBe(0);
    // The original five slots and the typed profit are exactly as before.
    const after = await db.select().from(s.accountSlots).where(eq(s.accountSlots.bulkSaleId, b.id));
    for (const x of before) expect(after.find((y) => y.id === x.id)).toEqual(x);
    expect((await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, b.id)))[0].profitCents).toBe(1234);
  });

  test("unallocated accounts are estimated, and labelled so", async () => {
    const sup = await supplier("Supplier D");
    const b = await bulkOrder(5, 250000);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 3 });
    const slots = await slotsForParent(db, "bulk", b.id);
    const ids = await stock(sup, 3);
    for (let i = 0; i < 3; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    const p = (await slotOrderFinance(db, "bulk", [{ id: b.id, revenueCents: 250000, accounts: 5 }])).get(b.id)!;
    expect([p.actualCostCents, p.estimatedCostCents, p.unassignedUnits, p.reconciled]).toEqual([63000, 36000, 2, false]);
  });
});

describe("refunds, commissions, legacy and test orders", () => {
  test("refund and commission are deducted from contribution only, gross margin unchanged", () => {
    const p = orderProfit({ revenueCents: 50000, accountCosts: [21000], estimateCents: 18000, replacementCostCents: 0, pendingReplacements: 0, refundCents: 50000, commissionCents: 2500 });
    expect([p.grossMarginCents, p.netContributionCents]).toEqual([29000, -23500]);
  });

  test("older manual and bulk orders keep their typed profit, labelled legacy", async () => {
    const legacy = await bulkOrder(2, 60000, 22000, new Date("2026-11-01T12:00:00Z"));
    const rows = await orderReconciliation(db, 500);
    const row = rows.find((r) => r.id === legacy.id)!;
    expect(row.profit).toBeNull();
    expect(row.typedProfitCents).toBe(22000);
  });

  test("test buyer orders are left out of order and supplier figures", async () => {
    const sup = await supplier("Supplier E");
    const { o, ds } = await siteOrder(1, 50000, testBuyerId);
    const [id] = await stock(sup, 1);
    await assignStock(db, { ref: { deliverableId: ds[0].id }, stockAccountId: id, actorUserId: adminId });
    expect((await retailOrderFinance(db, [o.id])).size).toBe(0);
    const f = (await supplierFinance(db)).find((x) => x.supplierId === sup)!;
    expect(f.assignedCostCents).toBe(0);
    expect(f.accountsUsed).toBe(0);
  });

  test("refunded order: its stock cost stays counted and is shown separately", async () => {
    const sup = await supplier("Supplier F");
    const { ds } = await siteOrder(1, 50000, buyerId, "refunded");
    const [id] = await stock(sup, 1);
    // Stock was assigned while it was paid; refunding doesn't rewrite that.
    await db.update(s.stockAccounts).set({ used: true }).where(eq(s.stockAccounts.id, id));
    await db.update(s.deliverables).set({ supplierId: sup, costCents: 21000 }).where(eq(s.deliverables.id, ds[0].id));
    const f = (await supplierFinance(db)).find((x) => x.supplierId === sup)!;
    expect([f.assignedCostCents, f.assignedOnRefundedCents]).toEqual([21000, 21000]);
  });
});

describe("supplier finance", () => {
  test("cash paid is separate from stock cost; ready and pending stock valued apart; lead time", async () => {
    const sup = await supplier("Supplier G");
    const po = await createPurchaseOrder(db, { supplierId: sup, units: 5, unitPriceCents: 21000, paymentTerms: "prepay", expectedOn: null, notes: null, actorUserId: adminId });
    if (!po.ok) throw new Error(po.error);
    await markOrdered(db, po.id, adminId);
    await db.update(s.purchaseOrders).set({ orderedAt: new Date("2026-12-01T15:00:00Z") }).where(eq(s.purchaseOrders.id, po.id));
    await recordPayment(db, { supplierId: sup, purchaseOrderId: po.id, kind: "advance", amountCents: 105000, method: null, reference: null, paidOn: "2026-12-01", note: null, actorUserId: adminId });
    const ids = await stock(sup, 5, null);
    await recordReceipt(db, { poId: po.id, stockAccountIds: ids, receivedOn: "2026-12-05", note: null, actorUserId: adminId });
    const b = await bulkOrder(3, 150000);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 3 });
    const slots = await slotsForParent(db, "bulk", b.id);
    for (let i = 0; i < 3; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    const [pendingId] = await db
      .insert(s.stockAccounts)
      .values({ supplierId: sup, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "pending", unitCostCents: 21000 })
      .returning({ id: s.stockAccounts.id });
    void pendingId;
    const f = (await supplierFinance(db)).find((x) => x.supplierId === sup)!;
    expect(f.cashPaidCents).toBe(105000);
    expect(f.assignedCostCents).toBe(63000);
    expect(f.receivedValueCents).toBe(105000);
    expect(f.advanceOutstandingCents).toBe(0);
    expect([f.readyUnits, f.readyValueCents]).toEqual([2, 42000]);
    expect([f.pendingUnits, f.pendingValueCents]).toEqual([1, 21000]);
    expect(f.avgLeadDays).toBe(4);
    expect(f.receiptCount).toBe(1);
    expect(f.approvedRate.small).toBe(true);
  });

  test("small samples are marked", () => {
    expect(rate(1, 3)).toEqual({ pct: 33.3, small: true });
    expect(rate(9, 10)).toEqual({ pct: 90, small: false });
    expect(rate(0, 0)).toEqual({ pct: null, small: true });
  });
});

describe("low-stock thresholds", () => {
  test("alert only when ready stock is below the level; 0 turns it off", async () => {
    const before = (await lowStock(db)).thresholds[0].ready;
    expect(await setLowStockThreshold(db, productId, before + 1, adminId)).toBe(true);
    expect((await lowStock(db)).alerts).toHaveLength(1);
    expect(await setLowStockThreshold(db, productId, 0, adminId)).toBe(true);
    expect((await lowStock(db)).alerts).toHaveLength(0);
    expect(await setLowStockThreshold(db, productId, -1, adminId)).toBe(false);
  });
});
