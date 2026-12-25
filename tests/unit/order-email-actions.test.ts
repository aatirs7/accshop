import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database with invented people. Nothing is emailed.
const h = vi.hoisted(() => ({ db: null as unknown as Database, session: null as unknown, send: vi.fn(), on: vi.fn() }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail: h.send, emailConfigured: h.on }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { resendPaymentInstructions } from "@/actions/admin/orders";
import { markOrderPaid } from "@/lib/payments/mark-paid";

let orderId: string;
const order = async () => (await h.db.select().from(s.orders).where(eq(s.orders.id, orderId)))[0];

beforeAll(async () => {
  const db = drizzle(new PGlite(), { schema: s });
  await migrate(db, { migrationsFolder: "drizzle" });
  h.db = db as unknown as Database;
}, 120_000);
beforeEach(async () => {
  h.send.mockReset().mockResolvedValue(true);
  h.on.mockReset().mockReturnValue(true);
  const n = Math.random().toString(36).slice(2, 8).toUpperCase();
  const [admin] = await h.db.insert(s.users).values({ email: `admin-${n}@example.test`, role: "admin" }).returning();
  const [buyer] = await h.db.insert(s.users).values({ email: `buyer-${n}@example.test` }).returning();
  const [product] = await h.db.insert(s.products).values({ slug: `p-${n}`, name: "Sample account", description: "x", tierLabel: "100K", followerMin: 100000, retailPriceCents: 55000 } as typeof s.products.$inferInsert).returning();
  const [o] = await h.db.insert(s.orders).values({ orderCode: `ACC-${n}`, userId: buyer.id, productId: product.id, quantity: 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "paypal", source: "retail", etaMinDays: 1, etaMaxDays: 5 } as typeof s.orders.$inferInsert).returning();
  h.session = { user: { id: admin.id, role: "admin" } };
  orderId = o.id;
});

describe("what happens around an email", () => {
  test("paid: one confirmation with the estimate, and a replay sends nothing more", async () => {
    await markOrderPaid(orderId, { method: "paypal" });
    const mine = () => h.send.mock.calls.map((c) => c[0]).filter((m) => m.kind === "order");
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ once: `order-paid/${orderId}` });
    expect(mine()[0].text).toContain("Estimated delivery: 1 to 5 days after payment");
    expect(await markOrderPaid(orderId, { method: "paypal" })).toMatchObject({ alreadyPaid: true });
    expect(mine()).toHaveLength(1);
  });
  test("paid: an order promised in hours says so", async () => {
    await h.db.update(s.orders).set({ etaMinDays: 0, etaMaxDays: 1, etaHours: 24 }).where(eq(s.orders.id, orderId));
    await markOrderPaid(orderId, { method: "paypal" });
    const [m] = h.send.mock.calls.map((c) => c[0]).filter((x) => x.kind === "order");
    expect(m.text).toContain("Estimated delivery: within 24 hours of payment. This is an estimate, not a guarantee.");
    expect(m.text).not.toContain("after payment");
  });
  test("a confirmation that fails never undoes the payment", async () => {
    h.send.mockResolvedValue(false);
    expect(await markOrderPaid(orderId, { method: "paypal" })).toEqual({ ok: true });
    expect((await order()).paymentStatus).toBe("paid");
  });
  test("sending the payment steps again says so when it did not work", async () => {
    h.send.mockResolvedValue(false);
    expect(await resendPaymentInstructions(orderId)).toMatchObject({ ok: false });
    h.send.mockResolvedValue(true);
    expect(await resendPaymentInstructions(orderId)).toEqual({ ok: true });
  });
});
