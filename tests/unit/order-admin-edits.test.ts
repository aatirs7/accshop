import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { applyOrderEdit, commissionPaidOut, REMOVED_REASON, removeOrder, restoreOrder } from "@/lib/orders/admin-edits";

// Each case builds its own order on one migrated in-memory database.
let db: Database;
let userId: string, productId: string, partnerId: string, affiliateId: string;
const b = Buffer.from("x");
let n = 0;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [u] = await db.insert(s.users).values({ email: "t@example.com" }).returning();
  userId = u.id;
  const [p] = await db.insert(s.products).values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 1000, costCents: 400 } as never).returning();
  productId = p.id;
  const [pa] = await db.insert(s.partners).values({ userId, businessName: "B", commissionRateBps: 1000 } as never).returning();
  partnerId = pa.id;
  const [af] = await db.insert(s.affiliates).values({ userId, code: "AFF" } as never).returning();
  affiliateId = af.id;
}, 60000);

async function paidOrder(quantity: number) {
  n += 1;
  const [o] = await db.insert(s.orders).values({ orderCode: `T${n}`, userId, productId, quantity, unitPriceCents: 1000, totalCents: 1000 * quantity, paymentMethod: "zelle", paymentStatus: "paid", paidAt: new Date() } as never).returning();
  const ds = await db.insert(s.deliverables).values(Array.from({ length: quantity }, () => ({ orderId: o.id }))).returning();
  await db.insert(s.payments).values({ orderId: o.id, method: "zelle", amountCents: o.totalCents });
  return { o, ds };
}
const count = async (t: typeof s.deliverables, orderId: string) =>
  (await db.select().from(t).where(eq(t.orderId, orderId))).length;

describe("order admin edits", () => {
  test("delete is soft: the order leaves the books but everything on it is kept", async () => {
    const { o, ds } = await paidOrder(2);
    const { o: other } = await paidOrder(1);
    await db.insert(s.credentials).values({ deliverableId: ds[0].id, ciphertext: b, iv: b, authTag: b, createdBy: userId });
    await db.insert(s.warrantyClaims).values({ deliverableId: ds[0].id, orderId: o.id, userId, reason: "r" });
    await db.insert(s.commissions).values({ partnerId, orderId: o.id, amountCents: 200 });
    await db.insert(s.affiliateCommissions).values({ affiliateId, orderId: o.id, amountCents: 20000 });

    const r = await db.transaction((tx) => removeOrder(tx, o.id));
    expect(r).toEqual({ ok: true, from: "paid" });

    const [gone] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(gone.paymentStatus).toBe("cancelled");
    expect(gone.paidAt).not.toBeNull();
    const [kept] = await db.select().from(s.orders).where(eq(s.orders.id, other.id));
    expect(kept.paymentStatus).toBe("paid");
    expect(await count(s.deliverables, o.id)).toBe(2);
    expect(await db.select().from(s.credentials).where(eq(s.credentials.deliverableId, ds[0].id))).toHaveLength(1);
    expect(await db.select().from(s.payments).where(eq(s.payments.orderId, o.id))).toHaveLength(1);
    const [pc] = await db.select().from(s.commissions).where(eq(s.commissions.orderId, o.id));
    expect(pc.status).toBe("reversed");
    const [ac] = await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id));
    expect(ac.status).toBe("reversed");
    expect(ac.reversalReason).toBe(REMOVED_REASON);

    // Removing twice is refused, restoring puts it all back.
    expect((await db.transaction((tx) => removeOrder(tx, o.id))).ok).toBe(false);
    expect((await db.transaction((tx) => restoreOrder(tx, o.id, "paid"))).ok).toBe(true);
    const [back] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(back.paymentStatus).toBe("paid");
    const [pc2] = await db.select().from(s.commissions).where(eq(s.commissions.orderId, o.id));
    expect(pc2.status).toBe("accrued");
    const [ac2] = await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id));
    expect(ac2.status).toBe("pending");
  });

  test("move: bulk order created and site order taken off the books together", async () => {
    const { o } = await paidOrder(3);
    await db.transaction(async (tx) => {
      const r = await removeOrder(tx, o.id);
      expect(r.ok).toBe(true);
      await tx.insert(s.bulkSales).values({ coachName: "Coach", accounts: 3, revenueCents: 3000, profitCents: 1800, soldAt: new Date() });
    });
    const [ord] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(ord.paymentStatus).toBe("cancelled");
    expect(await db.select().from(s.bulkSales).where(eq(s.bulkSales.coachName, "Coach"))).toHaveLength(1);
  });

  test("an abandoned checkout can't be restored into revenue", async () => {
    n += 1;
    const [o] = await db.insert(s.orders).values({ orderCode: `T${n}`, userId, productId, quantity: 1, unitPriceCents: 1000, totalCents: 1000, paymentMethod: "zelle", paymentStatus: "cancelled" } as never).returning();
    expect((await db.transaction((tx) => restoreOrder(tx, o.id, "paid"))).ok).toBe(false);
  });

  test("a paid-out commission blocks changes", async () => {
    const { o } = await paidOrder(1);
    await db.insert(s.affiliateCommissions).values({ affiliateId, orderId: o.id, amountCents: 10000, status: "paid" });
    expect(await commissionPaidOut(db, o.id)).toBe(true);
    const r = await db.transaction((tx) => applyOrderEdit(tx, o.id, { quantity: 2, totalCents: 2000, paidAt: o.paidAt }));
    expect(r.ok).toBe(false);
    expect((await db.transaction((tx) => removeOrder(tx, o.id))).ok).toBe(false);
  });

  test("edit up adds account rows and follows through to payment and commissions", async () => {
    const { o } = await paidOrder(2);
    await db.insert(s.commissions).values({ partnerId, orderId: o.id, amountCents: 200 });
    await db.insert(s.affiliateCommissions).values({ affiliateId, orderId: o.id, amountCents: 20000 });
    const r = await db.transaction((tx) => applyOrderEdit(tx, o.id, { quantity: 4, totalCents: 4500, paidAt: o.paidAt }));
    expect(r.ok).toBe(true);
    expect(await count(s.deliverables, o.id)).toBe(4);
    const [ord] = await db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(ord.quantity).toBe(4);
    expect(ord.totalCents).toBe(4500);
    const [pay] = await db.select().from(s.payments).where(eq(s.payments.orderId, o.id));
    expect(pay.amountCents).toBe(4500);
    const [pc] = await db.select().from(s.commissions).where(eq(s.commissions.orderId, o.id));
    expect(pc.amountCents).toBe(450);
    const [ac] = await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id));
    expect(ac.amountCents).toBe(40000);
  });

  test("edit down removes only unsent accounts and refuses below what was sent", async () => {
    const { o, ds } = await paidOrder(3);
    await db.insert(s.credentials).values({ deliverableId: ds[0].id, ciphertext: b, iv: b, authTag: b, createdBy: userId });
    await db.update(s.deliverables).set({ status: "delivered" }).where(eq(s.deliverables.id, ds[1].id));
    const tooFar = await db.transaction((tx) => applyOrderEdit(tx, o.id, { quantity: 1, totalCents: 1000, paidAt: o.paidAt }));
    expect(tooFar.ok).toBe(false);
    expect(await count(s.deliverables, o.id)).toBe(3);
    const ok = await db.transaction((tx) => applyOrderEdit(tx, o.id, { quantity: 2, totalCents: 2000, paidAt: o.paidAt }));
    expect(ok.ok).toBe(true);
    const left = await db.select().from(s.deliverables).where(eq(s.deliverables.orderId, o.id));
    expect(left.map((d) => d.id).sort()).toEqual([ds[0].id, ds[1].id].sort());
  });
});
