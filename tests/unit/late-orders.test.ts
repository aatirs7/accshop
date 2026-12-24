import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, pushes: [] as { title: string; body: string }[] }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async (p: { title: string; body: string }) => { h.pushes.push(p); } }));
import { dashboardData } from "@/lib/admin/dashboard";
import { alertLateOrders } from "@/lib/orders/late";

let db: Database, userId: string, productId: string;
const NOW = new Date("2026-12-24T20:00:00Z");
const HOURS = { etaMinDays: 0, etaMaxDays: 1, etaHours: 24 };
const DAYS = { etaMinDays: 1, etaMaxDays: 5, etaHours: null };
const NONE = { etaMinDays: null, etaMaxDays: null, etaHours: null };
const make = async (orderCode: string, hoursAgo: number, eta: object, more: object = {}) => {
  const at = new Date(NOW.getTime() - hoursAgo * 3_600_000);
  await db.insert(s.orders).values({ orderCode, userId, productId, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "paypal", paymentStatus: "paid", paidAt: at, createdAt: at, ...eta, ...more } as never);
};
const queue = async () => Object.fromEntries((await dashboardData(db, NOW)).queue.filter((q) => ["late", "past-target"].includes(q.key)).map((q) => [q.key, q.detail]));

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  [{ id: userId }] = await db.insert(s.users).values({ email: "late@example.test" }).returning();
  [{ id: productId }] = await db.insert(s.products).values({ slug: "late-p", name: "Sample", tierLabel: "S", followerMin: 0, retailPriceCents: 55000 } as never).returning();
}, 120_000);
beforeEach(async () => { h.pushes = []; await db.delete(s.orders); await db.delete(s.auditLogs); });

test("each order is measured by its own promise", async () => {
  await make("LATE", 25, HOURS);
  await make("SLOW", 6, HOURS);
  await make("FRESH", 2, HOURS);
  await make("OLD-OK", 60, DAYS);
  await make("OLD-LATE", 121, DAYS);
  await make("NO-PROMISE", 4000, NONE);
  await make("DONE", 90, HOURS, { fulfillmentStatus: "delivered", deliveredAt: NOW });
  await make("UNPAID", 30, HOURS, { paymentStatus: "pending", paidAt: null });
  expect(await queue()).toEqual({ late: "LATE, OLD-LATE", "past-target": "SLOW" });
});

test("the phone hears once past the target and once when late, with no buyer details", async () => {
  await make("ONE", 6, HOURS);
  expect(await alertLateOrders(NOW)).toEqual({ late: 0, pastTarget: 1 });
  expect(await alertLateOrders(NOW)).toEqual({ late: 0, pastTarget: 0 });
  const later = new Date(NOW.getTime() + 19 * 3_600_000);
  expect(await alertLateOrders(later)).toEqual({ late: 1, pastTarget: 0 });
  expect(await alertLateOrders(later)).toEqual({ late: 0, pastTarget: 0 });
  expect(h.pushes.map((p) => p.title)).toEqual(["Order still to deliver", "Order is late"]);
  expect(JSON.stringify(h.pushes)).not.toContain("late@example.test");
  expect(h.pushes[0].body).toContain("1 to 5 hours");
});

test("a delivered order goes quiet", async () => {
  await make("TWO", 30, HOURS);
  await db.update(s.orders).set({ fulfillmentStatus: "delivered", deliveredAt: NOW }).where(eq(s.orders.orderCode, "TWO"));
  expect(await alertLateOrders(NOW)).toEqual({ late: 0, pastTarget: 0 });
});
