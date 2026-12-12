import { test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { deleteOrderRows } from "@/lib/orders/delete-order";

test("deleting a fully linked order", async () => {
  const db = drizzle(new PGlite(), { schema: s });
  await migrate(db, { migrationsFolder: "drizzle" });
  const b = Buffer.from("x");
  const [u] = await db.insert(s.users).values({ email: "t@example.com" }).returning();
  const [p] = await db.insert(s.products).values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 1000, costCents: 400 } as never).returning();
  const [sup] = await db.insert(s.suppliers).values({ name: "S" } as never).returning();
  const [o] = await db.insert(s.orders).values({ orderCode: "AAA1", userId: u.id, productId: p.id, quantity: 2, unitPriceCents: 1000, totalCents: 2000, paymentMethod: "zelle", paymentStatus: "paid" } as never).returning();
  const [o2] = await db.insert(s.orders).values({ orderCode: "BBB2", userId: u.id, productId: p.id, quantity: 1, unitPriceCents: 1000, totalCents: 1000, paymentMethod: "zelle" } as never).returning();
  const [d] = await db.insert(s.deliverables).values({ orderId: o.id }).returning();
  await db.insert(s.credentials).values({ deliverableId: d.id, ciphertext: b, iv: b, authTag: b, createdBy: u.id });
  const [st] = await db.insert(s.stockAccounts).values({ supplierId: sup.id, productId: p.id, ciphertext: b, iv: b, authTag: b, used: true, usedByDeliverableId: d.id }).returning();
  await db.insert(s.payments).values({ orderId: o.id, method: "zelle", amountCents: 2000 });
  await db.insert(s.warrantyClaims).values({ deliverableId: d.id, orderId: o.id, userId: u.id, reason: "r" });

  await db.transaction(async (tx) => { await deleteOrderRows(tx as never, o.id); });

  expect(await db.select().from(s.orders).where(eq(s.orders.id, o.id))).toHaveLength(0);
  expect(await db.select().from(s.orders).where(eq(s.orders.id, o2.id))).toHaveLength(1);
  expect(await db.select().from(s.deliverables)).toHaveLength(0);
  expect(await db.select().from(s.credentials)).toHaveLength(0);
  expect(await db.select().from(s.payments)).toHaveLength(0);
  const [st2] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, st.id));
  expect(st2.used).toBe(true);
  expect(st2.usedByDeliverableId).toBeNull();
}, 60000);
