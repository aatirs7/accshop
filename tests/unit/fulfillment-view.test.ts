import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { Database } from "@/lib/db";
import * as s from "@/lib/db/schema";

const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
const sendEmail = vi.fn();
vi.mock("@/lib/email/resend", () => ({ sendEmail }));

import { planFulfillment, type Need } from "@/lib/fulfillment/plan";
import { fulfillmentView, fulfillmentViewOn, sampleView } from "@/lib/fulfillment/view";
import { assignStock, markAccountDelivered, slotsForParent, unassignStock } from "@/lib/inventory/slots";
import { createPurchaseOrder, markOrdered } from "@/lib/purchasing/store";
import { cancelWholesaleOrder, confirmWholesalePayment, createWholesaleOrder, type Deps } from "@/lib/wholesale/store";

const at = (d: number) => new Date(Date.UTC(2026, 11, d, 15));
const need = (key: string, waiting: number, day: number, over: Partial<Need> = {}): Need => ({ key, ref: key, who: key, href: "", paidAt: at(day), productId: "a", waiting, held: 0, ...over });

describe("the plan", () => {
  test("first paid first served, in whatever order the records come", () => {
    const list = [need("late", 3, 9), need("early", 4, 2), need("middle", 2, 5)];
    const p = planFulfillment(list, new Map([["a", 5]]));
    expect(p.lines.map((l) => [l.key, l.fromStock, l.missing, l.state])).toEqual([["early", 4, 0, "ready"], ["middle", 1, 1, "part"], ["late", 0, 3, "short"]]);
    expect(planFulfillment([...list].reverse(), new Map([["a", 5]]))).toEqual(p);
    expect([p.waiting, p.canGo, p.missing]).toEqual([9, 5, 4]);
  });
  test("the same second is settled by the key, never by chance", () => {
    expect(planFulfillment([need("b", 1, 2), need("a", 1, 2)], new Map([["a", 1]])).lines.map((l) => [l.key, l.fromStock])).toEqual([["a", 1], ["b", 0]]);
  });
  test("stock of one product never covers another", () => {
    const p = planFulfillment([need("x", 2, 1, { productId: "b" })], new Map([["a", 9]]));
    expect(p.lines[0]).toMatchObject({ state: "short", missing: 2 });
    expect(p.products).toEqual([{ productId: "b", ready: 0, needed: 2, missing: 2, left: 0 }]);
  });
  test("an account already on the order is not taken from stock again", () => {
    const p = planFulfillment([need("x", 3, 1, { held: 2 }), need("y", 2, 2, { held: 2 })], new Map([["a", 1]]));
    expect(p.lines.map((l) => [l.state, l.held, l.fromStock, l.missing])).toEqual([["ready", 2, 1, 0], ["hand_over", 2, 0, 0]]);
  });
  test("an order without a product is left for the owner and takes nothing", () => {
    const p = planFulfillment([need("x", 2, 1, { productId: null }), need("y", 1, 2)], new Map([["a", 1]]));
    expect(p.lines.map((l) => [l.state, l.fromStock, l.missing])).toEqual([["choose", 0, 0], ["ready", 1, 0]]);
    expect(p.toChoose).toBe(2);
  });
  test("a thousand mixed cases: never more than there is, and every account is counted once", () => {
    let seed = 7;
    const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 1000; i++) {
      const ready = new Map([["a", r(8)], ["b", r(4)]]);
      const p = planFulfillment(Array.from({ length: r(9) }, (_, k) => need(`k${k}`, r(6), 1 + r(20), { held: r(8), productId: ["a", "b", null][r(3)] })), ready);
      for (const l of p.lines) expect(l.held + l.fromStock + l.missing + (l.state === "choose" ? l.waiting - l.held : 0)).toBe(l.waiting);
      for (const x of p.products) expect(x.ready - x.left).toBe(p.lines.filter((l) => l.productId === x.productId).reduce((t, l) => t + l.fromStock, 0));
      expect(p.held + p.canGo + p.missing + p.toChoose).toBe(p.waiting);
    }
  });
});

let db: Database;
let admin: string, buyer: string, product: string, supplier: string, partner: string;
const blob = Buffer.from("synthetic-login-value");
const paid = new Map<string, number>();
let c = 0;
const deps: Deps = {
  appUrl: "http://localhost:3999",
  provider: {
    createCheckout: async (i) => ({ url: `https://pay.example.test/${++c}`, orderId: `f_${c}`, processor: "STRIPE", idempotencyKey: `${i.orderCode}` }),
    getStatus: async (id) => (paid.has(id) ? { status: "PAID", amountMinorUnits: paid.get(id)!, currency: "USD" } : { status: "PENDING", amountMinorUnits: 0, currency: "USD" }),
  },
};
const link = async (qty: number) => {
  const r = await createWholesaleOrder(db, { partnerId: partner, productId: product, quantity: qty, unitPriceCents: 50000, expectedTotalCents: qty * 50000, currency: "USD", actorUserId: admin }, deps);
  if (!r.ok) throw new Error(r.error);
  return { id: r.bulkSaleId, total: qty * 50000, checkout: `f_${c}`, code: r.orderCode };
};
const settle = async (l: { id: string; total: number; checkout: string }, amount = l.total) => {
  paid.set(l.checkout, amount);
  return confirmWholesalePayment(db, l.id, deps);
};
const stock = async (n: number, status: "approved" | "pending" | "rejected" = "approved") =>
  (await db.insert(s.stockAccounts).values(Array.from({ length: n }, () => ({ supplierId: supplier, productId: product, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: status, unitCostCents: 21000 })) as never).returning({ id: s.stockAccounts.id })).map((x) => x.id);
const everything = async () => {
  const t = (await db.execute(sql`select table_name n from information_schema.tables where table_schema = 'public' order by 1`)) as unknown as { rows: { n: string }[] };
  const out: Record<string, unknown> = {};
  for (const { n } of t.rows) out[n] = ((await db.execute(sql.raw(`select count(*)::int c, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from "${n}" x`))) as unknown as { rows: unknown[] }).rows[0];
  return out;
};
const line = async (id: string) => (await fulfillmentView(db)).plan.lines.find((l) => l.key === `bulk:${id}`);

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  admin = (await db.insert(s.users).values({ email: "f-admin@example.test", role: "admin" } as never).returning())[0].id;
  buyer = (await db.insert(s.users).values({ email: "f-buyer@example.test", name: "Fictional Buyer" } as never).returning())[0].id;
  product = (await db.insert(s.products).values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000 } as never).returning())[0].id;
  supplier = (await db.insert(s.suppliers).values({ name: "Fictional supplier", contactHandle: "@private-contact" } as never).returning())[0].id;
  partner = (await db.insert(s.partners).values({ businessName: "Fictional Coach", status: "approved" } as never).returning())[0].id;
}, 60000);
afterAll(() => expect(sendEmail).not.toHaveBeenCalled());

describe("the owner's view", () => {
  test("only paid orders and only checked stock take part", async () => {
    await stock(3);
    await stock(2, "pending");
    await stock(4, "rejected");
    const unpaid = await link(4);
    const wrong = await link(2);
    await settle(wrong, 100);
    const ok = await link(5);
    await settle(ok);
    const v = await fulfillmentView(db);
    expect(v.plan.lines.map((l) => l.ref)).toEqual([ok.code]);
    expect(v.plan.lines[0]).toMatchObject({ waiting: 5, fromStock: 3, missing: 2, state: "part", who: "Fictional Coach" });
    expect(v.toCheck).toBe(2);
    expect(await line(unpaid.id)).toBeUndefined();
  });

  test("handing over part of an order moves only that part", async () => {
    const [{ id }] = (await db.select({ id: s.bulkSales.id }).from(s.bulkSales).where(eq(s.bulkSales.paymentStatus, "paid"))) as { id: string }[];
    const slots = await slotsForParent(db, "bulk", id);
    const free = (await db.select({ id: s.stockAccounts.id }).from(s.stockAccounts).where(eq(s.stockAccounts.reviewStatus, "approved"))).map((x) => x.id);
    expect(await assignStock(db, { ref: { slotId: slots[0].id }, stockAccountId: free[0], actorUserId: admin })).toMatchObject({ ok: true });
    expect(await line(id)).toMatchObject({ waiting: 5, held: 1, fromStock: 2, missing: 2 });
    expect(await markAccountDelivered(db, { ref: { slotId: slots[0].id }, at: new Date() })).toMatchObject({ ok: true });
    expect(await line(id)).toMatchObject({ waiting: 4, held: 0, fromStock: 2, missing: 2 });
    // Put on by mistake and taken off again: back where it was.
    await assignStock(db, { ref: { slotId: slots[1].id }, stockAccountId: free[1], actorUserId: admin });
    expect(await line(id)).toMatchObject({ held: 1, fromStock: 1 });
    await unassignStock(db, { ref: { slotId: slots[1].id }, actorUserId: admin });
    expect(await line(id)).toMatchObject({ held: 0, fromStock: 2 });
  });

  test("two orders reaching for the same last account: one gets it, and a retry adds nothing", async () => {
    const [a, b] = [await link(1), await link(1)];
    await settle(a);
    await settle(b);
    const [one] = await stock(1);
    const ids = [(await slotsForParent(db, "bulk", a.id))[0].id, (await slotsForParent(db, "bulk", b.id))[0].id];
    const tries = await Promise.all(ids.map((id) => assignStock(db, { ref: { slotId: id }, stockAccountId: one, actorUserId: admin, idempotencyKey: `race-${id}` })));
    expect(tries.filter((t) => t.ok)).toHaveLength(1);
    const won = ids[tries.findIndex((t) => t.ok)];
    expect(await assignStock(db, { ref: { slotId: won }, stockAccountId: one, actorUserId: admin, idempotencyKey: `race-${won}` })).toMatchObject({ ok: true, already: true });
    const held = [await line(a.id), await line(b.id)].map((l) => l!.held);
    expect(held.sort()).toEqual([0, 1]);
  });

  test("a payment told twice is one order, and a cancelled order leaves the plan", async () => {
    const l = await link(2);
    await Promise.all([settle(l), settle(l), settle(l)]);
    expect(await line(l.id)).toMatchObject({ waiting: 2 });
    expect((await fulfillmentView(db)).plan.lines.filter((x) => x.key === `bulk:${l.id}`)).toHaveLength(1);
    const gone = await link(1);
    await cancelWholesaleOrder(db, gone.id, admin, deps);
    expect(await line(gone.id)).toBeUndefined();
  });

  test("a refunded site order drops out, a paid one counts what is not handed over", async () => {
    const order = async (status: "paid" | "refunded", qty: number) => {
      const [o] = await db.insert(s.orders).values({ orderCode: `F${++c}`, userId: buyer, productId: product, quantity: qty, unitPriceCents: 50000, totalCents: 50000 * qty, paymentMethod: "zelle", paymentStatus: status, paidAt: at(1) } as never).returning();
      const d = await db.insert(s.deliverables).values(Array.from({ length: qty }, () => ({ orderId: o.id })) as never).returning();
      return { o, d };
    };
    const good = await order("paid", 3);
    const back = await order("refunded", 2);
    await db.update(s.deliverables).set({ status: "delivered", deliveredAt: at(2) }).where(eq(s.deliverables.id, good.d[0].id));
    const lines = (await fulfillmentView(db)).plan.lines;
    expect(lines[0]).toMatchObject({ ref: good.o.orderCode, waiting: 2 });
    expect(lines.some((l) => l.ref === back.o.orderCode)).toBe(false);

    // One replacement per original: the request for an account that is itself a replacement is marked.
    const [again] = await db.insert(s.deliverables).values({ orderId: good.o.id, replacesDeliverableId: good.d[0].id, status: "delivered", deliveredAt: at(3) } as never).returning();
    for (const d of [good.d[0], again]) await db.insert(s.warrantyClaims).values({ deliverableId: d.id, orderId: good.o.id, userId: buyer, reason: "private words from the buyer" } as never);
    const claims = (await fulfillmentView(db)).claims;
    expect(claims.map((x) => x.canReplace).sort()).toEqual([false, true]);
  });

  test("supplier orders: late first, drafts and practice left out", async () => {
    const po = async (units: number, expectedOn: string | null, ordered = true, isTest = false) => {
      const r = await createPurchaseOrder(db, { supplierId: supplier, units, unitPriceCents: 21000, paymentTerms: "prepay", expectedOn, notes: "private note", actorUserId: admin, isTest } as never);
      if (!r.ok) throw new Error(r.error);
      if (ordered) await markOrdered(db, r.id, admin);
      if (isTest) await db.update(s.purchaseOrders).set({ isTest: true }).where(eq(s.purchaseOrders.id, r.id));
      return r.reference;
    };
    const none = await po(2, null);
    const late = await po(3, "2020-01-01");
    await po(9, "2020-01-01", false);
    await po(9, "2020-01-01", true, true);
    const v = await fulfillmentView(db);
    expect(v.suppliers.map((x) => [x.ref, x.due, x.late])).toEqual([[late, 3, true], [none, 2, false]]);
    expect(v.onOrder).toBe(5);
  });

  test("looking changes nothing in any table and shows no login, contact, email or private words", async () => {
    const before = await everything();
    const text = JSON.stringify(await fulfillmentView(db));
    expect(await everything()).toEqual(before);
    for (const secret of ["synthetic-login-value", "@private-contact", "example.test", "private words", "private note"]) expect(text).not.toContain(secret);
  });

  test("off unless the setting says on, and the preview is invented and adds up", () => {
    expect(fulfillmentViewOn()).toBe(false);
    const v = sampleView(at(20));
    expect(v.plan.held + v.plan.canGo + v.plan.missing + v.plan.toChoose).toBe(v.plan.waiting);
    expect(new Set(v.plan.lines.map((l) => l.state))).toEqual(new Set(["hand_over", "ready", "part", "short", "choose"]));
    expect(v.plan.lines.every((l) => l.ref.startsWith("SAMPLE-") && l.href === "")).toBe(true);
  });
});
