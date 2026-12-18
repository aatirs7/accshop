import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { fulfilledDateToInstant, sameShopDay, shopDateString } from "@/lib/orders/status";
import { applyFulfilledDate } from "@/lib/orders/fulfilled-date";
import {
  accountWarranty,
  assignStock,
  markAccountDelivered,
  recordReplacement,
  setUpSlots,
  slotsForParent,
  warrantyEndsAt,
  warrantyStartForDeliverable,
} from "@/lib/inventory/slots";

// Synthetic data only, on an in-memory database. Nothing here touches a real
// order, customer or supplier.
let db: Database;
let userId: string, productId: string, supplierId: string;
const blob = Buffer.from("synthetic");
let n = 0;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [u] = await db.insert(s.users).values({ email: "dates@example.test" }).returning();
  userId = u.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Fictional supplier" } as never).returning();
  supplierId = sup.id;
}, 60000);

async function stock(qty: number) {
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
        unitCostCents: 21000,
      })),
    )
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}

async function siteOrder(quantity: number, createdAt?: Date, paidAt = new Date("2026-12-10T15:00:00Z")) {
  n += 1;
  const [o] = await db
    .insert(s.orders)
    .values({
      orderCode: `DATE${n}`,
      userId,
      productId,
      quantity,
      unitPriceCents: 50000,
      totalCents: 50000 * quantity,
      paymentMethod: "zelle",
      paymentStatus: "paid",
      paidAt,
      ...(createdAt ? { createdAt } : {}),
    } as never)
    .returning();
  const ds = await db
    .insert(s.deliverables)
    .values(Array.from({ length: quantity }, () => ({ orderId: o.id })))
    .returning();
  return { o, ds };
}

const deliverable = async (id: string) => (await db.select().from(s.deliverables).where(eq(s.deliverables.id, id)))[0];
const order = async (id: string) => (await db.select().from(s.orders).where(eq(s.orders.id, id)))[0];

describe("display on New York time", () => {
  test("evening UTC rollover: 9:30pm New York on Dec 16 reads Dec 16, and the box agrees", () => {
    const at = new Date("2026-12-17T02:30:00Z");
    expect(formatDate(at)).toBe("Dec 16, 2026");
    expect(shopDateString(at)).toBe("2026-12-16");
    // Warranty end shown on the same clock: 14 days later, Dec 30.
    expect(formatDate(warrantyEndsAt(at)!)).toBe("Dec 30, 2026");
  });

  test("DST: spring forward and fall back keep the New York day", () => {
    // Mar 8 2026, clocks go forward at 2am. 11:30pm EST Mar 7 and 11:30pm EDT Mar 8.
    expect(formatDate(new Date("2026-03-08T04:30:00Z"))).toBe("Mar 7, 2026");
    expect(formatDate(new Date("2026-03-09T03:30:00Z"))).toBe("Mar 8, 2026");
    // Nov 1 2026, clocks go back at 2am. 11:30pm EDT Oct 31 and 11:30pm EST Nov 1.
    expect(formatDate(new Date("2026-11-01T03:30:00Z"))).toBe("Oct 31, 2026");
    expect(formatDate(new Date("2026-11-02T04:30:00Z"))).toBe("Nov 1, 2026");
    // A picked day on a DST day reads back as that day.
    const now = new Date("2026-12-18T15:00:00Z");
    for (const day of ["2026-03-08", "2026-11-01"]) {
      expect(shopDateString(fulfilledDateToInstant(day, now)!)).toBe(day);
      expect(formatDate(fulfilledDateToInstant(day, now)!)).toBe(day === "2026-03-08" ? "Mar 8, 2026" : "Nov 1, 2026");
    }
    // A warranty spanning the change still ends 14 x 24 hours later.
    const start = new Date("2026-10-25T23:00:00Z");
    expect(warrantyEndsAt(start)!.getTime() - start.getTime()).toBe(14 * 86_400_000);
  });

  test("sale dates stored at midday UTC keep their day", () => {
    expect(formatDate(new Date(Date.UTC(2026, 11, 16, 12)))).toBe("Dec 16, 2026");
    expect(sameShopDay(new Date("2026-12-17T02:30:00Z"), new Date("2026-12-16T16:00:00Z"))).toBe(true);
  });
});

describe("unchanged date saves are true no-ops", () => {
  const evening = new Date("2026-12-17T02:30:00Z"); // 9:30pm New York, Dec 16
  const later = new Date("2026-12-20T15:00:00Z");

  test("site account: re-saving the date in the box keeps the exact moment and warranty end", async () => {
    const { ds } = await siteOrder(1);
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: evening });
    const boxDay = shopDateString((await deliverable(ds[0].id)).deliveredAt!);
    expect(boxDay).toBe("2026-12-16");
    const res = await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: fulfilledDateToInstant(boxDay, later)! });
    expect(res.ok && res.already).toBe(true);
    const after = await deliverable(ds[0].id);
    expect(after.deliveredAt!.toISOString()).toBe(evening.toISOString());
    expect(warrantyEndsAt(after.deliveredAt)!.toISOString()).toBe(warrantyEndsAt(evening)!.toISOString());
  });

  test("manual or bulk account: same", async () => {
    const [b] = await db
      .insert(s.bulkSales)
      .values({ coachName: "Fictional coach", accounts: 1, revenueCents: 50000, profitCents: 0, soldAt: new Date() })
      .returning();
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 1 });
    const [slot] = await slotsForParent(db, "bulk", b.id);
    await markAccountDelivered(db, { ref: { slotId: slot.id }, at: evening });
    await markAccountDelivered(db, { ref: { slotId: slot.id }, at: fulfilledDateToInstant("2026-12-16", later)! });
    const [after] = await slotsForParent(db, "bulk", b.id);
    expect(after.deliveredAt!.toISOString()).toBe(evening.toISOString());
  });

  test("a different day does move it", async () => {
    const { ds } = await siteOrder(1);
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: evening });
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: fulfilledDateToInstant("2026-12-15", later)! });
    expect(shopDateString((await deliverable(ds[0].id)).deliveredAt!)).toBe("2026-12-15");
  });

  test("order-level date on an older order: same day is a no-op", async () => {
    const { o } = await siteOrder(2, new Date("2026-12-01T15:00:00Z"), new Date("2026-12-01T15:00:00Z"));
    expect((await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-16", now: evening })).ok).toBe(true);
    const first = (await order(o.id)).deliveredAt!;
    const again = await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-16", now: later });
    expect(again.ok && again.unchanged).toBe(true);
    expect((await order(o.id)).deliveredAt!.toISOString()).toBe(first.toISOString());
  });
});

describe("order-level fulfilled date", () => {
  const now = new Date("2026-12-24T15:00:00Z");

  test("newer per-account order, partial delivery: only undelivered accounts are marked, set dates are kept", async () => {
    const { o, ds } = await siteOrder(3, undefined, new Date("2026-12-18T15:00:00Z"));
    const a = new Date("2026-12-19T02:30:00Z");
    const b = new Date("2026-12-21T16:00:00Z");
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: a });
    await markAccountDelivered(db, { ref: { deliverableId: ds[1].id }, at: b });
    const res = await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-23", now });
    expect(res.ok).toBe(true);
    expect((await deliverable(ds[0].id)).deliveredAt!.toISOString()).toBe(a.toISOString());
    expect((await deliverable(ds[1].id)).deliveredAt!.toISOString()).toBe(b.toISOString());
    expect(shopDateString((await deliverable(ds[2].id)).deliveredAt!)).toBe("2026-12-23");
    expect((await order(o.id)).fulfillmentStatus).toBe("delivered");
  });

  test("newer per-account order already delivered: an order-level change is refused, nothing moves", async () => {
    const { o, ds } = await siteOrder(2, undefined, new Date("2026-12-18T15:00:00Z"));
    const a = new Date("2026-12-19T02:30:00Z");
    for (const d of ds) await markAccountDelivered(db, { ref: { deliverableId: d.id }, at: a });
    const before = (await order(o.id)).deliveredAt!;
    const res = await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-22", now });
    expect(res.ok).toBe(false);
    for (const d of ds) expect((await deliverable(d.id)).deliveredAt!.toISOString()).toBe(a.toISOString());
    expect((await order(o.id)).deliveredAt!.toISOString()).toBe(before.toISOString());
  });

  test("legacy order: the order-level change still moves every account, as before", async () => {
    const legacyAt = new Date("2026-12-01T15:00:00Z");
    const { o, ds } = await siteOrder(2, legacyAt, legacyAt);
    await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-05", now });
    await applyFulfilledDate(db, { orderId: o.id, day: "2026-12-06", now });
    for (const d of ds) expect(shopDateString((await deliverable(d.id)).deliveredAt!)).toBe("2026-12-06");
    // Legacy warranty still runs from the order date, not per account.
    const w = accountWarranty({ perAccount: false, kind: "retail", deliveredAt: null, isReplacement: false, orderDeliveredAt: (await order(o.id)).deliveredAt });
    expect(w.tracked && formatDate(w.endsAt!)).toBe("Dec 20, 2026");
  });
});

describe("replacement inheritance", () => {
  test("a no-op re-save of the original keeps the replacement's warranty end", async () => {
    const { o, ds } = await siteOrder(1, undefined, new Date("2026-12-18T15:00:00Z"));
    const [st, rep] = await stock(2);
    await assignStock(db, { ref: { deliverableId: ds[0].id }, stockAccountId: st, actorUserId: userId });
    const originalAt = new Date("2026-12-19T02:30:00Z"); // evening of Dec 18 in New York
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: originalAt });
    expect((await recordReplacement(db, { original: { deliverableId: ds[0].id }, stockAccountId: rep, actorUserId: userId })).ok).toBe(true);
    await markAccountDelivered(db, { ref: { deliverableId: ds[0].id }, at: fulfilledDateToInstant("2026-12-18", new Date("2026-12-24T15:00:00Z"))! });
    const [replacement] = await db.select().from(s.deliverables).where(eq(s.deliverables.replacesDeliverableId, ds[0].id));
    const start = await warrantyStartForDeliverable(db, replacement, o.createdAt);
    expect(start!.toISOString()).toBe(originalAt.toISOString());
    expect(formatDate(warrantyEndsAt(start)!)).toBe("Jan 1, 2027");
  });
});
