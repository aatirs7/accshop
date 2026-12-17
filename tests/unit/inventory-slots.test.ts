import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, count, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { availableStock } from "@/lib/inventory/store";
import {
  accountWarranty,
  assignStock,
  markAccountDelivered,
  notChargedAsReplacement,
  recordReplacement,
  replaceForClaim,
  setUpSlots,
  slotsForParent,
  unassignStock,
  warrantyStartForDeliverable,
} from "@/lib/inventory/slots";

// Synthetic data only. Stock rows carry placeholder bytes, never a login.
let db: Database;
let userId: string, productId: string, supplierId: string;
const blob = Buffer.from("synthetic");
const DAY = 86_400_000;
let n = 0;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [u] = await db.insert(s.users).values({ email: "admin@example.test" }).returning();
  userId = u.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 30000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Synthetic supplier" } as never).returning();
  supplierId = sup.id;
}, 60000);

async function stock(qty: number, unitCostCents = 21000) {
  const rows = await db
    .insert(s.stockAccounts)
    .values(
      Array.from({ length: qty }, () => ({
        supplierId,
        productId,
        ciphertext: blob,
        iv: blob,
        authTag: blob,
        reviewStatus: "approved" as const,
        unitCostCents,
      })),
    )
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}

async function availableCount() {
  const [{ c }] = await db.select({ c: count() }).from(s.stockAccounts).where(availableStock);
  return Number(c);
}

async function bulk(accounts: number) {
  const [b] = await db
    .insert(s.bulkSales)
    .values({ coachName: "Synthetic coach", accounts, revenueCents: accounts * 30000, profitCents: 0, soldAt: new Date() })
    .returning();
  return b;
}

async function siteOrder(quantity: number) {
  n += 1;
  const [o] = await db
    .insert(s.orders)
    .values({
      orderCode: `SLOT${n}`,
      userId,
      productId,
      quantity,
      unitPriceCents: 30000,
      totalCents: 30000 * quantity,
      paymentMethod: "zelle",
      paymentStatus: "paid",
      paidAt: new Date(),
    } as never)
    .returning();
  const ds = await db
    .insert(s.deliverables)
    .values(Array.from({ length: quantity }, () => ({ orderId: o.id })))
    .returning();
  return { o, ds };
}

async function ledgerTotal(slotIds: string[]) {
  const rows = await db.select().from(s.replacements);
  return rows.filter((r) => r.slotId && slotIds.includes(r.slotId)).reduce((t, r) => t + r.costCents, 0);
}

describe("five units at $210, delivered 2 then 3", () => {
  test("each account carries supplier and cost, and its own warranty from its own delivery", async () => {
    const b = await bulk(5);
    expect((await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 5 })).ok).toBe(true);
    const slots = await slotsForParent(db, "bulk", b.id);
    expect(slots).toHaveLength(5);
    const ids = await stock(5);
    for (let i = 0; i < 5; i++) {
      const r = await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: userId });
      expect(r.ok).toBe(true);
    }
    let after = await slotsForParent(db, "bulk", b.id);
    // Assigned is not delivered: allocation never starts a warranty.
    for (const sl of after) {
      expect(sl.unitCostCents).toBe(21000);
      expect(sl.supplierName).toBe("Synthetic supplier");
      const w = accountWarranty({ perAccount: true, kind: "bulk", deliveredAt: sl.deliveredAt, isReplacement: false });
      expect(w.tracked && w.endsAt).toBeNull();
    }

    const first = new Date("2026-12-20T15:00:00Z");
    const second = new Date("2026-12-23T18:00:00Z");
    for (const sl of after.slice(0, 2)) await markAccountDelivered(db, { ref: { slotId: sl.id }, at: first });
    for (const sl of after.slice(2)) await markAccountDelivered(db, { ref: { slotId: sl.id }, at: second });
    after = await slotsForParent(db, "bulk", b.id);
    const ends = after.map((sl) => {
      const w = accountWarranty({ perAccount: true, kind: "bulk", deliveredAt: sl.deliveredAt, isReplacement: false });
      return w.tracked ? w.endsAt?.toISOString() : null;
    });
    const e1 = new Date(first.getTime() + 14 * DAY).toISOString();
    const e2 = new Date(second.getTime() + 14 * DAY).toISOString();
    expect(ends).toEqual([e1, e1, e2, e2, e2]);
    expect(after.reduce((t, sl) => t + (sl.unitCostCents ?? 0), 0)).toBe(5 * 21000);
  });

  test("site order: partial delivery keeps the order open until every account is delivered", async () => {
    const { o, ds } = await siteOrder(5);
    const ids = await stock(5);
    for (let i = 0; i < 5; i++) {
      expect((await assignStock(db, { ref: { deliverableId: ds[i].id }, stockAccountId: ids[i], actorUserId: userId })).ok).toBe(true);
    }
    const [d0] = await db.select().from(s.deliverables).where(eq(s.deliverables.id, ds[0].id));
    expect(d0.costCents).toBe(21000);
    expect(d0.supplierId).toBe(supplierId);

    const first = new Date("2026-12-20T15:00:00Z");
    const second = new Date("2026-12-22T15:00:00Z");
    for (const d of ds.slice(0, 2)) await markAccountDelivered(db, { ref: { deliverableId: d.id }, at: first });
    let [ord] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(ord.fulfillmentStatus).toBe("sourcing");
    expect(ord.deliveredAt).toBeNull();
    for (const d of ds.slice(2)) await markAccountDelivered(db, { ref: { deliverableId: d.id }, at: second });
    [ord] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(ord.fulfillmentStatus).toBe("delivered");
    const rows = await db.select().from(s.deliverables).where(eq(s.deliverables.orderId, o.id));
    const starts = rows.map((r) => r.deliveredAt?.toISOString()).sort();
    expect(starts).toEqual([first, first, second, second, second].map((d) => d.toISOString()));
  });
});

describe("atomic assignment", () => {
  test("two requests racing for one stock account: only one wins", async () => {
    const b = await bulk(2);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 2 });
    const [a, c] = await slotsForParent(db, "bulk", b.id);
    const [stockId] = await stock(1);
    const results = await Promise.all([
      assignStock(db, { ref: { slotId: a.id }, stockAccountId: stockId, actorUserId: userId, idempotencyKey: "race-key-a-0001" }),
      assignStock(db, { ref: { slotId: c.id }, stockAccountId: stockId, actorUserId: userId, idempotencyKey: "race-key-c-0001" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const holders = await db.select().from(s.accountSlots).where(eq(s.accountSlots.stockAccountId, stockId));
    expect(holders).toHaveLength(1);
  });

  test("two stock accounts racing for one slot: only one lands", async () => {
    const b = await bulk(1);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 1 });
    const [slot] = await slotsForParent(db, "bulk", b.id);
    const [x, y] = await stock(2);
    const results = await Promise.all([
      assignStock(db, { ref: { slotId: slot.id }, stockAccountId: x, actorUserId: userId }),
      assignStock(db, { ref: { slotId: slot.id }, stockAccountId: y, actorUserId: userId }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const used = await db.select().from(s.stockAccounts).where(and(eq(s.stockAccounts.used, true), sql`${s.stockAccounts.id} in (${x}, ${y})`));
    expect(used).toHaveLength(1);
  });

  test("available count drops exactly once, even on a retried request", async () => {
    const b = await bulk(2);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 2 });
    const [a, c] = await slotsForParent(db, "bulk", b.id);
    const [stockId] = await stock(1);
    const before = await availableCount();
    const key = "retry-key-000001";
    const r1 = await assignStock(db, { ref: { slotId: a.id }, stockAccountId: stockId, actorUserId: userId, idempotencyKey: key });
    const r2 = await assignStock(db, { ref: { slotId: a.id }, stockAccountId: stockId, actorUserId: userId, idempotencyKey: key });
    const r3 = await assignStock(db, { ref: { slotId: c.id }, stockAccountId: stockId, actorUserId: userId });
    expect(r1.ok).toBe(true);
    expect(r2.ok && r2.already).toBe(true);
    expect(r3.ok).toBe(false);
    expect(await availableCount()).toBe(before - 1);
    const history = await db.select().from(s.stockAssignments).where(eq(s.stockAssignments.stockAccountId, stockId));
    expect(history.filter((h) => h.action === "assign")).toHaveLength(1);

    // Unassign puts it back once and keeps the history.
    expect((await unassignStock(db, { ref: { slotId: a.id }, actorUserId: userId })).ok).toBe(true);
    expect(await availableCount()).toBe(before);
    const after = await db.select().from(s.stockAssignments).where(eq(s.stockAssignments.stockAccountId, stockId));
    expect(after.map((h) => h.action).sort()).toEqual(["assign", "unassign"]);
  });

  test("pending, rejected or unpriced stock can't be assigned", async () => {
    const b = await bulk(1);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 1 });
    const [slot] = await slotsForParent(db, "bulk", b.id);
    const [pending] = await db
      .insert(s.stockAccounts)
      .values({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "pending", unitCostCents: 21000 })
      .returning();
    expect((await assignStock(db, { ref: { slotId: slot.id }, stockAccountId: pending.id, actorUserId: userId })).ok).toBe(false);
    const [noCost] = await stock(1, null as unknown as number);
    const r = await assignStock(db, { ref: { slotId: slot.id }, stockAccountId: noCost, actorUserId: userId });
    expect(r.ok).toBe(false);
    const [still] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, noCost));
    expect(still.used).toBe(false);
  });
});

describe("replacements", () => {
  async function deliveredSiteAccount(at: Date) {
    const { o, ds } = await siteOrder(1);
    const [stockId] = await stock(1);
    await assignStock(db, { ref: { deliverableId: ds[0].id }, stockAccountId: stockId, actorUserId: userId });
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at });
    return { o, d: ds[0] };
  }

  async function siteCost(orderId: string) {
    const [row] = await db
      .select({ c: sql<number>`coalesce(sum(coalesce(${s.deliverables.costCents}, 18000)), 0)` })
      .from(s.deliverables)
      .where(and(eq(s.deliverables.orderId, orderId), notChargedAsReplacement));
    return Number(row.c);
  }

  test("claim Replace then Overview Replace on the same account: charged $210 once, not $420", async () => {
    const { o, d } = await deliveredSiteAccount(new Date("2026-12-20T15:00:00Z"));
    const claimRes = await db.transaction((tx) => replaceForClaim(tx, { deliverableId: d.id, orderId: o.id }));
    expect(claimRes.created).toBe(true);
    const [repStock] = await stock(1);
    const assigned = await assignStock(db, { ref: { deliverableId: claimRes.replacementDeliverableId }, stockAccountId: repStock, actorUserId: userId });
    expect(assigned.ok).toBe(true);

    const [other] = await stock(1);
    const viaOverview = await recordReplacement(db, { original: { deliverableId: d.id }, stockAccountId: other, actorUserId: userId });
    expect(viaOverview.ok).toBe(false);

    const slotIds = (await db.select().from(s.accountSlots)).map((x) => x.id);
    expect(await ledgerTotal(slotIds)).toBe(21000);
    // The replacement's deliverable is left out of site cost, so the
    // original's $210 plus the ledger's $210 is the whole cost.
    expect(await siteCost(o.id)).toBe(21000);
    const [unused] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, other));
    expect(unused.used).toBe(false);
  });

  test("Overview Replace then claim Replace: the claim links the same replacement, nothing new is charged", async () => {
    const { o, d } = await deliveredSiteAccount(new Date("2026-12-20T15:00:00Z"));
    const [repStock] = await stock(1);
    const before = (await db.select().from(s.replacements)).reduce((t, r) => t + r.costCents, 0);
    const r = await recordReplacement(db, { original: { deliverableId: d.id }, stockAccountId: repStock, actorUserId: userId });
    expect(r.ok).toBe(true);
    const claimRes = await db.transaction((tx) => replaceForClaim(tx, { deliverableId: d.id, orderId: o.id }));
    expect(claimRes.created).toBe(false);
    const after = (await db.select().from(s.replacements)).reduce((t, x) => t + x.costCents, 0);
    expect(after - before).toBe(21000);
    expect(await db.select().from(s.deliverables).where(eq(s.deliverables.replacesDeliverableId, d.id))).toHaveLength(1);
    expect(await siteCost(o.id)).toBe(21000);
  });

  test("one replacement per account, and a replacement can't be replaced", async () => {
    const b = await bulk(1);
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 1 });
    const [slot] = await slotsForParent(db, "bulk", b.id);
    const ids = await stock(4);
    await assignStock(db, { ref: { slotId: slot.id }, stockAccountId: ids[0], actorUserId: userId });
    expect((await recordReplacement(db, { original: { slotId: slot.id }, stockAccountId: ids[1], actorUserId: userId })).ok).toBe(false); // not delivered yet
    await markAccountDelivered(db, { ref: { slotId: slot.id }, at: new Date("2026-12-20T15:00:00Z") });
    const first = await recordReplacement(db, { original: { slotId: slot.id }, stockAccountId: ids[1], actorUserId: userId });
    expect(first.ok).toBe(true);
    const second = await recordReplacement(db, { original: { slotId: slot.id }, stockAccountId: ids[2], actorUserId: userId });
    expect(second.ok).toBe(false);
    if (!first.ok) return;
    await markAccountDelivered(db, { ref: { slotId: first.slotId }, at: new Date("2026-12-25T15:00:00Z") });
    const third = await recordReplacement(db, { original: { slotId: first.slotId }, stockAccountId: ids[3], actorUserId: userId });
    expect(third.ok).toBe(false);
    expect(await ledgerTotal([first.slotId])).toBe(21000);
    // A retry of the successful request is a no-op.
    const racing = await Promise.all([
      recordReplacement(db, { original: { slotId: slot.id }, stockAccountId: ids[2], actorUserId: userId }),
      recordReplacement(db, { original: { slotId: slot.id }, stockAccountId: ids[3], actorUserId: userId }),
    ]);
    expect(racing.every((x) => !x.ok)).toBe(true);
  });

  test("a replacement never resets the warranty", async () => {
    const originalAt = new Date("2026-12-20T15:00:00Z");
    const { o, d } = await deliveredSiteAccount(originalAt);
    const [repStock] = await stock(1);
    const r = await recordReplacement(db, { original: { deliverableId: d.id }, stockAccountId: repStock, actorUserId: userId });
    expect(r.ok).toBe(true);
    const [rep] = await db.select().from(s.deliverables).where(eq(s.deliverables.replacesDeliverableId, d.id));
    const laterAt = new Date("2026-12-30T15:00:00Z");
    await markAccountDelivered(db, { ref: { deliverableId: rep.id }, at: laterAt });
    const [repAfter] = await db.select().from(s.deliverables).where(eq(s.deliverables.id, rep.id));
    expect(repAfter.deliveredAt?.toISOString()).toBe(laterAt.toISOString());

    const start = await warrantyStartForDeliverable(db, repAfter, o.createdAt);
    expect(start?.toISOString()).toBe(originalAt.toISOString());
    const w = accountWarranty({
      perAccount: true,
      kind: "retail",
      deliveredAt: repAfter.deliveredAt,
      originalDeliveredAt: originalAt,
      isReplacement: true,
    });
    expect(w.tracked && w.endsAt?.toISOString()).toBe(new Date(originalAt.getTime() + 14 * DAY).toISOString());
  });

  test("older orders keep their order-level warranty; older manual and bulk orders aren't tracked", () => {
    const orderAt = new Date("2026-11-01T15:00:00Z");
    const w = accountWarranty({ perAccount: false, kind: "retail", deliveredAt: new Date(), isReplacement: false, orderDeliveredAt: orderAt });
    expect(w.tracked && w.endsAt?.toISOString()).toBe(new Date(orderAt.getTime() + 14 * DAY).toISOString());
    expect(accountWarranty({ perAccount: false, kind: "bulk", deliveredAt: new Date(), isReplacement: false }).tracked).toBe(false);
  });
});
