import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Fictional buyers, partners and a pretend
// card processor; nothing real is touched, nothing is sent.
const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
const sendEmail = vi.fn();
vi.mock("@/lib/email/resend", () => ({ sendEmail }));
const redirect = vi.fn((to: string) => {
  throw new Error(`REDIRECT ${to}`);
});
vi.mock("next/navigation", () => ({ redirect }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { addDays, parseMetricsRange, shopDays, shopMidnight } from "@/lib/admin/metrics-range";
import { shopDayStart, shopToday } from "@/lib/orders/status";
import { basisNote, dashboardData, overviewMoney } from "@/lib/admin/dashboard";
import { allOrderRows, countRows, filterRows } from "@/lib/admin/orders-view";
import { legacyTotals } from "@/lib/db/queries/reporting";
import { NEW_ORDERS_FROM, financeTotals, newOrders, supplierFinance } from "@/lib/finance/reports";
import { overviewProfit, sumProfit, type DateWindow } from "@/lib/finance/profit";
import { cancelWholesaleOrder, confirmWholesalePayment, createWholesaleOrder, type Deps } from "@/lib/wholesale/store";
import { assignStock, markAccountDelivered, setUpSlots, slotsForParent } from "@/lib/inventory/slots";
import { createPurchaseOrder, markOrdered, recordPayment, recordReceipt, unlinkedStock } from "@/lib/purchasing/store";
import { ASK_NAV, INVENTORY_TABS, MORE_NAV, NEW_ACTIONS, NEW_MANUAL_ACTIONS, ORDERS_TABS, PRIMARY_NAV, navPath } from "@/lib/admin/nav";

const HOUR = 3_600_000;

/* ------------------------------------------------------------------ */
/* New York days                                                       */
/* ------------------------------------------------------------------ */

describe("Today and other periods in New York days", () => {
  test("Today is midnight to midnight New York time by default (winter)", () => {
    const r = parseMetricsRange({}, new Date("2026-12-19T20:00:00Z"));
    expect(r.preset).toBe("today");
    expect(r.from?.toISOString()).toBe("2026-12-19T05:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-12-20T05:00:00.000Z");
  });

  test("late evening in New York is still the New York day, not the UTC day", () => {
    const r = parseMetricsRange({ range: "today" }, new Date("2026-12-20T03:30:00Z"));
    expect(r.from?.toISOString()).toBe("2026-12-19T05:00:00.000Z");
  });

  test("just after midnight New York starts a fresh day", () => {
    const r = parseMetricsRange({ range: "today" }, new Date("2026-12-20T05:01:00Z"));
    expect(r.from?.toISOString()).toBe("2026-12-20T05:00:00.000Z");
  });

  test("summer days start at 04:00 UTC (EDT)", () => {
    const r = parseMetricsRange({ range: "today" }, new Date("2026-07-04T12:00:00Z"));
    expect(r.from?.toISOString()).toBe("2026-07-04T04:00:00.000Z");
    expect(r.to!.getTime() - r.from!.getTime()).toBe(24 * HOUR);
  });

  test("spring forward day (8 Mar 2026) is 23 hours long", () => {
    const r = parseMetricsRange({ range: "today" }, new Date("2026-03-08T18:00:00Z"));
    expect(r.from?.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(r.to!.getTime() - r.from!.getTime()).toBe(23 * HOUR);
  });

  test("fall back day (1 Nov 2026) is 25 hours long", () => {
    const r = parseMetricsRange({ range: "today" }, new Date("2026-11-01T18:00:00Z"));
    expect(r.from?.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(r.to!.getTime() - r.from!.getTime()).toBe(25 * HOUR);
  });

  test("the 1am hour that happens twice on 1 Nov belongs to 1 Nov", () => {
    const first = parseMetricsRange({}, new Date("2026-11-01T05:30:00Z")); // 1:30 EDT
    const second = parseMetricsRange({}, new Date("2026-11-01T06:30:00Z")); // 1:30 EST
    expect(first.from?.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(second.from?.toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  test("shop midnight agrees with the existing shopDayStart every 3 hours of 2026 and 2027", { timeout: 60000 }, () => {
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2028, 0, 1); t += 3 * HOUR) {
      const now = new Date(t);
      expect(shopMidnight(shopToday(now)).getTime()).toBe(shopDayStart(now).getTime());
    }
  });

  test("This month covers whole New York days across a clock change", () => {
    const r = parseMetricsRange({ range: "month" }, new Date("2026-03-20T12:00:00Z"));
    expect(r.from?.toISOString()).toBe("2026-03-01T05:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-04-01T04:00:00.000Z");
    const nov = parseMetricsRange({ range: "month" }, new Date("2026-11-15T12:00:00Z"));
    expect(nov.from?.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(nov.to?.toISOString()).toBe("2026-12-01T05:00:00.000Z");
  });

  test("custom days, bad input and old bookmarks", () => {
    const c = parseMetricsRange({ range: "custom", fromDay: "2026-11-01", toDay: "2026-11-01" });
    expect(c.to!.getTime() - c.from!.getTime()).toBe(25 * HOUR);
    expect(c.fromDay).toBe("2026-11-01");
    const now = new Date("2026-12-19T20:00:00Z");
    expect(parseMetricsRange({ range: "custom", fromDay: "2026-11-05", toDay: "2026-11-01" }, now).preset).toBe("today");
    // An impossible start day is ignored, leaving only the end bound.
    const bad = parseMetricsRange({ range: "custom", fromDay: "2026-02-30", toDay: "2026-03-01" }, now);
    expect(bad.from).toBeUndefined();
    expect(bad.to?.toISOString()).toBe("2026-03-02T05:00:00.000Z");
    expect(parseMetricsRange({ range: "nope" }, now).preset).toBe("today");
    const old = parseMetricsRange({ range: "custom", from: "1000", to: "2000" }, now);
    expect(old.from?.getTime()).toBe(1000);
    expect(old.to?.getTime()).toBe(2000);
    expect(parseMetricsRange({ range: "all" }, now).from).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* Database: totals, unpaid links, status counts, queue                */
/* ------------------------------------------------------------------ */

let db: Database;
let adminId: string, buyerId: string, productId: string, supplierId: string;
const partnerIds: string[] = [];
let seq = 0;
const blob = Buffer.from("synthetic");

let n = 0;
const paidFor = new Map<string, number>();
const deps: Deps = {
  appUrl: "http://localhost:3999",
  provider: {
    createCheckout: async (i) => ({ url: `https://pay.example.test/c/${++n}`, orderId: `bo_t_${n}`, processor: "STRIPE", idempotencyKey: `${i.orderCode}a${i.totalCents}` }),
    getStatus: async (id) => (paidFor.has(id) ? { status: "PAID", amountMinorUnits: paidFor.get(id)!, currency: "USD" } : { status: "PENDING", amountMinorUnits: 0, currency: "USD" }),
  },
};

async function link(qty: number, price: number, partner = 0) {
  const r = await createWholesaleOrder(db, { partnerId: partnerIds[partner], productId, quantity: qty, unitPriceCents: price, expectedTotalCents: qty * price, currency: "USD", actorUserId: adminId }, deps);
  if (!r.ok) throw new Error(r.error);
  return { ...r, total: qty * price, checkout: `bo_t_${n}` };
}
async function pay(l: { bulkSaleId: string; total: number; checkout: string }, amount = l.total) {
  paidFor.set(l.checkout, amount);
  return confirmWholesalePayment(db, l.bulkSaleId, deps);
}
async function site(o: { qty: number; status: "paid" | "pending" | "refunded"; at: Date; created?: Date; method?: "zelle" | "paypal" | "stripe" }) {
  const [row] = await db
    .insert(s.orders)
    .values({
      orderCode: `OWN${++seq}`,
      userId: buyerId,
      productId,
      quantity: o.qty,
      unitPriceCents: 50000,
      totalCents: 50000 * o.qty,
      paymentMethod: o.method ?? "zelle",
      paymentStatus: o.status,
      paidAt: o.status === "pending" ? null : o.at,
      createdAt: o.created ?? o.at,
    } as never)
    .returning();
  await db.insert(s.deliverables).values(Array.from({ length: o.qty }, () => ({ orderId: row.id })) as never);
  return row;
}
async function stock(qty: number) {
  return (
    await db
      .insert(s.stockAccounts)
      .values(Array.from({ length: qty }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved" as const, unitCostCents: 21000 })))
      .returning({ id: s.stockAccounts.id })
  ).map((r) => r.id);
}

/** The Overview's figures for a window, composed by hand from the functions the old Overview called. */
async function composed(w: DateWindow) {
  const legacy = await legacyTotals({ ...w, createdBefore: NEW_ORDERS_FROM });
  return overviewProfit(legacy, sumProfit(await newOrders(db), w));
}

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  adminId = (await db.insert(s.users).values({ email: "owner-ux-admin@example.test", role: "admin" } as never).returning())[0].id;
  buyerId = (await db.insert(s.users).values({ email: "owner-ux-buyer@example.test" } as never).returning())[0].id;
  productId = (
    await db.insert(s.products).values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning()
  )[0].id;
  supplierId = (await db.insert(s.suppliers).values({ name: "Fictional supplier" } as never).returning())[0].id;
  for (const name of ["Fictional Coach A", "Fictional Coach B"]) {
    partnerIds.push((await db.insert(s.partners).values({ businessName: name, status: "approved" } as never).returning())[0].id);
  }
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
});

describe("Totals match the existing calculation for the same New York days", () => {
  test("older sales around both 2026 clock changes", async () => {
    const OLD = (iso: string) => new Date(iso);
    // 1 Nov 2026: 00:30 EDT is 04:30Z, so it belongs to 1 Nov; 23:59 on 31 Oct (03:59Z) does not.
    await site({ qty: 1, status: "paid", at: OLD("2026-11-01T04:30:00Z") });
    await site({ qty: 2, status: "paid", at: OLD("2026-11-01T03:59:00Z") });
    // 23:30 EST on 1 Nov is 04:30Z on 2 Nov, still 1 Nov in New York.
    await site({ qty: 3, status: "paid", at: OLD("2026-11-02T04:30:00Z") });
    // 8 Mar 2026: 23:30 EDT is 03:30Z on 9 Mar, still 8 Mar.
    await site({ qty: 1, status: "paid", at: OLD("2026-03-09T03:30:00Z") });
    await site({ qty: 1, status: "paid", at: OLD("2026-03-08T05:10:00Z") });
    // Hand entries are stored at noon UTC of the typed day.
    await db.insert(s.bulkSales).values({ coachName: "Old coach", accounts: 4, revenueCents: 120000, profitCents: 30000, soldAt: OLD("2026-11-01T12:00:00Z"), createdAt: OLD("2026-11-01T12:00:00Z") } as never);
    await db.insert(s.manualOrders).values({ customerName: "Old buyer", amountCents: 45000, profitCents: 10000, soldAt: OLD("2026-03-08T12:00:00Z"), createdAt: OLD("2026-03-08T12:00:00Z") } as never);

    const nov1 = parseMetricsRange({ range: "custom", fromDay: "2026-11-01", toDay: "2026-11-01" });
    const [m] = await overviewMoney(db, [nov1]);
    // 1 + 3 site accounts at $500, plus the $1,200 bulk order.
    expect(m.revenueCents).toBe(50000 + 150000 + 120000);
    const c = await composed(nov1);
    expect(m.revenueCents).toBe(c.revenueCents);
    expect(m.contributionCents).toBe(c.contributionCents);

    const mar8 = parseMetricsRange({ range: "custom", fromDay: "2026-03-08", toDay: "2026-03-08" });
    const [mm] = await overviewMoney(db, [mar8]);
    expect(mm.revenueCents).toBe(50000 + 50000 + 45000);
    expect(basisNote(mm).short).toBe("Older sales as entered");
  });

  test("every New York day of March and November adds up to the month", async () => {
    for (const [month, days] of [["2026-03", 31], ["2026-11", 30]] as const) {
      const windows = Array.from({ length: days }, (_, i) => shopDays(addDays(`${month}-01`, i), addDays(`${month}-01`, i)));
      const monthRange = parseMetricsRange({ range: "month" }, new Date(`${month}-15T12:00:00Z`));
      const [whole, ...each] = await overviewMoney(db, [monthRange, ...windows]);
      expect(each.reduce((t, p) => t + p.revenueCents, 0)).toBe(whole.revenueCents);
      expect(each.reduce((t, p) => t + p.contributionCents, 0)).toBe(whole.contributionCents);
      expect(whole.revenueCents).toBeGreaterThan(0);
    }
  });

  test("last 7 days counts site, bulk and manual sales from the first day through now, and nothing before", async () => {
    // Read at 3pm New York time on 10 Jul 2026, so the window is 4 to 10 Jul (EDT).
    const now = new Date("2026-07-10T19:00:00Z");
    const week = parseMetricsRange({ range: "7d" }, now);
    await site({ qty: 1, status: "paid", at: new Date("2026-07-04T04:00:00Z") }); // first minute of 4 Jul
    await site({ qty: 2, status: "paid", at: new Date("2026-07-04T03:59:59Z") }); // last second of 3 Jul
    await site({ qty: 1, status: "paid", at: new Date("2026-07-10T18:59:00Z") }); // a minute ago
    const unpaid = await site({ qty: 5, status: "pending", at: new Date("2026-07-08T12:00:00Z") }); // unpaid, never counted
    // Created before the window but paid inside it: the paid date decides.
    await site({ qty: 1, status: "paid", at: new Date("2026-07-06T12:00:00Z"), created: new Date("2026-06-20T12:00:00Z") });
    await db.insert(s.bulkSales).values({ coachName: "Week coach", accounts: 2, revenueCents: 80000, profitCents: 20000, soldAt: new Date("2026-07-05T12:00:00Z"), createdAt: new Date("2026-07-05T12:00:00Z") } as never);
    await db.insert(s.manualOrders).values({ customerName: "Week buyer", amountCents: 30000, profitCents: 9000, soldAt: new Date("2026-07-04T12:00:00Z"), createdAt: new Date("2026-07-04T12:00:00Z") } as never);
    await db.insert(s.manualOrders).values({ customerName: "Before", amountCents: 70000, profitCents: 9000, soldAt: new Date("2026-07-03T12:00:00Z"), createdAt: new Date("2026-07-03T12:00:00Z") } as never);

    const days = Array.from({ length: 7 }, (_, i) => shopDays(addDays("2026-07-04", i), addDays("2026-07-04", i)));
    const [m, ...each] = await overviewMoney(db, [week, ...days]);
    expect(m.revenueCents).toBe(3 * 50000 + 80000 + 30000);
    expect(each.reduce((t, p) => t + p.revenueCents, 0)).toBe(m.revenueCents);
    expect(each.reduce((t, p) => t + p.contributionCents, 0)).toBe(m.contributionCents);
    const c = await composed(week);
    expect(m.contributionCents).toBe(c.contributionCents);
    // The same days picked by hand give the same figures.
    const [custom] = await overviewMoney(db, [parseMetricsRange({ range: "custom", fromDay: "2026-07-04", toDay: "2026-07-10" })]);
    expect(custom).toEqual(m);
    // Later tests count what is waiting, so leave no unpaid order behind.
    await db.delete(s.deliverables).where(eq(s.deliverables.orderId, unpaid.id));
    await db.delete(s.orders).where(eq(s.orders.id, unpaid.id));
  });

  test("newer orders around the 2027 spring clock change go through the shared calculation", async () => {
    // 14 Mar 2027 is a spring forward day. 00:10 EST = 05:10Z.
    const at = new Date("2027-03-14T05:10:00Z");
    const before = new Date("2027-03-14T04:50:00Z"); // 23:50 on 13 Mar
    await site({ qty: 2, status: "paid", at });
    await site({ qty: 1, status: "paid", at: before });
    const day = shopDays("2027-03-14", "2027-03-14");
    expect(day.to.getTime() - day.from.getTime()).toBe(23 * HOUR);
    const [m] = await overviewMoney(db, [day]);
    const c = await composed(day);
    expect(m.revenueCents).toBe(100000);
    expect(m.fresh.siteOrders).toBe(1);
    expect(m.contributionCents).toBe(c.contributionCents);
    expect(basisNote(m).short).toBe("Some costs estimated");
  });
});

describe("Payment links: every unpaid one, and only paid money counted", () => {
  let paidLink: Awaited<ReturnType<typeof link>>;
  test("205 unpaid links are all listed and none is counted", async () => {
    const beforeAll = (await overviewMoney(db, [{}]))[0];
    for (let i = 0; i < 205; i++) await link(2, 25000, i % 2);
    paidLink = await link(4, 30000);
    await pay(paidLink);
    const afterAll = (await overviewMoney(db, [{}]))[0];
    // Only the paid link joins revenue.
    expect(afterAll.revenueCents - beforeAll.revenueCents).toBe(120000);

    const rows = await allOrderRows(db);
    const unpaid = filterRows(rows, { type: "link", group: "unpaid" });
    expect(unpaid.length).toBe(205);
    expect(unpaid.every((r) => r.payToken)).toBe(true);
    const d = await dashboardData(db);
    expect(d.position.unpaidLinks).toBe(205);
    expect(d.position.unpaidLinksCents).toBe(205 * 50000);
    expect(d.queue.find((q) => q.key === "unpaid-links")?.count).toBe(205);
  });

  test("review, expired and cancelled links are never counted and are labelled", async () => {
    const before = (await overviewMoney(db, [{}]))[0].revenueCents;
    const wrong = await link(3, 27000);
    await pay(wrong, 100);
    const late = await link(2, 27000);
    await db.update(s.bulkPaymentLinks).set({ expiresAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(s.bulkPaymentLinks.bulkSaleId, late.bulkSaleId));
    const gone = await link(2, 27000);
    expect((await cancelWholesaleOrder(db, gone.bulkSaleId, adminId, deps)).ok).toBe(true);
    expect((await overviewMoney(db, [{}]))[0].revenueCents).toBe(before);

    const rows = await allOrderRows(db);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(wrong.bulkSaleId)).toMatchObject({ group: "review", status: "Payment needs a look" });
    expect(byId.get(late.bulkSaleId)).toMatchObject({ group: "closed", status: "Expired, not paid" });
    expect(byId.get(gone.bulkSaleId)).toMatchObject({ group: "closed", status: "Cancelled" });
    const d = await dashboardData(db);
    expect(d.queue.find((q) => q.key === "link-review")?.count).toBe(1);
    // The expired one is no longer an unpaid link, even before the hourly sweep marks it.
    expect(d.position.unpaidLinks).toBe(205);
  });

  test("a paid link with accounts left to deliver shows the right count", async () => {
    const slots = await slotsForParent(db, "bulk", paidLink.bulkSaleId);
    const ids = await stock(2);
    for (let i = 0; i < 2; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    await markAccountDelivered(db, { ref: { slotId: slots[0].id }, at: new Date() });
    const row = (await allOrderRows(db)).find((r) => r.id === paidLink.bulkSaleId)!;
    expect(row).toMatchObject({ type: "link", group: "paid", outstanding: 3 });
  });
});

describe("Status counts across every order type", () => {
  test("site, link, hand bulk and manual orders are counted once each", async () => {
    const at = new Date("2026-12-18T15:00:00Z");
    const paidSite = await site({ qty: 2, status: "paid", at });
    const pendingSite = await site({ qty: 1, status: "pending", at, method: "paypal" });
    await site({ qty: 1, status: "pending", at, method: "stripe" }); // a failed card checkout: not an order here
    const refunded = await site({ qty: 1, status: "refunded", at });
    const [newBulk] = await db.insert(s.bulkSales).values({ coachName: "Hand coach", accounts: 3, revenueCents: 90000, profitCents: 20000, soldAt: at, createdAt: at } as never).returning();
    await setUpSlots(db, { kind: "bulk", parentId: newBulk.id, count: 3 });
    const [noSlots] = await db.insert(s.manualOrders).values({ customerName: "Manual, no accounts yet", amountCents: 30000, soldAt: at, createdAt: at } as never).returning();

    const rows = await allOrderRows(db);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(paidSite.id)).toMatchObject({ type: "site", group: "paid", outstanding: 2 });
    expect(byId.get(pendingSite.id)).toMatchObject({ type: "site", group: "review", status: "Payment to confirm" });
    expect(byId.get(refunded.id)).toMatchObject({ group: "closed", status: "Refunded", outstanding: 0 });
    expect(byId.get(newBulk.id)).toMatchObject({ type: "bulk", outstanding: 3 });
    expect(byId.get(noSlots.id)).toMatchObject({ type: "manual", outstanding: null });
    // Older hand entries were not tracked per account, so they never flood the queue.
    const old = rows.find((r) => r.who === "Old coach")!;
    expect(old.outstanding).toBeNull();

    const c = countRows(rows);
    expect(c.byType.site + c.byType.link + c.byType.bulk + c.byType.manual).toBe(rows.length);
    expect(c.byGroup.paid + c.byGroup.unpaid + c.byGroup.review + c.byGroup.closed).toBe(rows.length);
    expect(rows.filter((r) => r.type === "site").length).toBe((await db.select().from(s.orders)).filter((o) => o.paymentMethod !== "stripe").length);
    expect(c.byType.link).toBe((await db.select().from(s.bulkPaymentLinks)).length);
    expect(c.byType.bulk + c.byType.link).toBe((await db.select().from(s.bulkSales)).length);
    expect(c.byType.manual).toBe((await db.select().from(s.manualOrders)).length);

    const d = await dashboardData(db);
    expect(d.position.stillToDeliver).toBe(c.outstandingUnits);
    expect(d.queue.find((q) => q.key === "app-payments")?.count).toBe(1);
    const outstandingSite = rows.filter((r) => r.type === "site" && (r.outstanding ?? 0) > 0).length;
    expect(d.queue.find((q) => q.key === "retail-owed")?.count).toBe(outstandingSite);
  });

  test("search and filters", async () => {
    const rows = await allOrderRows(db);
    expect(filterRows(rows, { q: "hand coach" }).map((r) => r.who)).toEqual(["Hand coach"]);
    expect(filterRows(rows, { type: "manual" }).every((r) => r.type === "manual")).toBe(true);
    expect(filterRows(rows, { group: "outstanding" }).every((r) => (r.outstanding ?? 0) > 0)).toBe(true);
  });
});

describe("Supplier money and stock exceptions", () => {
  test("payable equals Supplier finance and an overdue delivery is flagged", async () => {
    const today = shopToday();
    const po = await createPurchaseOrder(db, { supplierId, units: 10, unitPriceCents: 20000, paymentTerms: "prepay", expectedOn: addDays(today, -3), notes: null, actorUserId: adminId });
    if (!po.ok) throw new Error(po.error);
    await markOrdered(db, po.id, adminId);
    const notYet = await createPurchaseOrder(db, { supplierId, units: 5, unitPriceCents: 20000, paymentTerms: "prepay", expectedOn: addDays(today, 3), notes: null, actorUserId: adminId });
    if (!notYet.ok) throw new Error(notYet.error);
    await markOrdered(db, notYet.id, adminId);
    await db.insert(s.stockAccounts).values({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "pending" } as never);

    const d = await dashboardData(db);
    const fin = financeTotals(await supplierFinance(db));
    expect(d.position.supplierPayableCents).toBe(fin.payableCents);
    expect(d.position.supplierUnitsOwed).toBe(fin.unitsOwed);
    expect(d.queue.find((q) => q.key === "overdue-po")?.count).toBe(1);
    expect(d.queue.find((q) => q.key === "stock-check")?.count).toBe(1);
  });

  test("an account handed over before its delivery was written: found, and writing it settles the order without touching the sale", async () => {
    const [sup] = await db.insert(s.suppliers).values({ name: "Unwritten Supplier" } as never).returning();
    const today = shopToday();
    const po = await createPurchaseOrder(db, { supplierId: sup.id, units: 1, unitPriceCents: 21000, paymentTerms: "prepay", expectedOn: addDays(today, -1), notes: null, actorUserId: adminId });
    if (!po.ok) throw new Error(po.error);
    await markOrdered(db, po.id, adminId);
    const paid = await recordPayment(db, { supplierId: sup.id, purchaseOrderId: po.id, kind: "advance", amountCents: 21000, paidOn: today, method: null, reference: null, note: null, actorUserId: adminId } as never);
    expect(paid.ok).toBe(true);
    const [acc] = await db.insert(s.stockAccounts).values({ supplierId: sup.id, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "approved", used: true } as never).returning();
    const [sale] = await db.insert(s.manualOrders).values({ customerName: "Fictional", amountCents: 42000, profitCents: 0, profitEntered: false, accounts: 1, soldAt: new Date() }).returning();
    const [slot] = await db.insert(s.accountSlots).values({ kind: "manual", manualOrderId: sale.id, position: 1, stockAccountId: acc.id, supplierId: sup.id, unitCostCents: 21000, assignedAt: new Date(), deliveredAt: new Date() }).returning();

    const before = await dashboardData(db);
    const row = before.queue.find((q) => q.key === "unlinked-stock")!;
    expect(row.detail).toContain(po.reference);
    expect((await unlinkedStock(db, sup.id)).map((x) => x.id)).toEqual([acc.id]);
    const money = (await overviewMoney(db, [{}]))[0];

    const done = await recordReceipt(db, { poId: po.id, stockAccountIds: [acc.id], receivedOn: today, note: null, actorUserId: adminId });
    expect(done).toMatchObject({ ok: true, linked: 1 });
    const after = await dashboardData(db);
    expect(after.position.supplierUnitsOwed).toBe(before.position.supplierUnitsOwed - 1);
    expect(after.position.supplierAdvanceCents).toBe(before.position.supplierAdvanceCents - 21000);
    expect(after.queue.find((q) => q.key === "unlinked-stock")?.count ?? 0).toBe(row.count - 1);
    expect(after.queue.find((q) => q.key === "overdue-po")!.count).toBe(before.queue.find((q) => q.key === "overdue-po")!.count - 1);
    expect((await overviewMoney(db, [{}]))[0]).toEqual(money);
    const [same] = await db.select().from(s.accountSlots).where(eq(s.accountSlots.id, slot.id));
    expect(same).toEqual(slot);
  });

  test("a manual sale counts its accounts: typed, or set up on it, and none when nobody said", async () => {
    const accounts = async () => (await overviewMoney(db, [{}]))[0].orders.accounts;
    const start = await accounts();
    const add = (n: number | null) => db.insert(s.manualOrders).values({ customerName: "Fictional", amountCents: 55000, profitCents: 0, profitEntered: false, accounts: n, soldAt: new Date() }).returning();
    await add(2);
    expect(await accounts()).toBe(start + 2);
    const [silent] = await add(null);
    expect(await accounts()).toBe(start + 2);
    await db.insert(s.accountSlots).values({ kind: "manual", manualOrderId: silent.id, position: 1 });
    expect(await accounts()).toBe(start + 3);
  });
});

describe("Decisions in the queue", () => {
  test("claims, support escalations, bot drafts, commissions and wholesale to deliver are counted", async () => {
    const at = new Date("2026-12-18T15:00:00Z");
    const o1 = await site({ qty: 1, status: "paid", at });
    const o2 = await site({ qty: 1, status: "paid", at });
    const o3 = await site({ qty: 1, status: "paid", at });
    const [d1] = await db.select().from(s.deliverables).where(eq(s.deliverables.orderId, o1.id));
    await db.insert(s.warrantyClaims).values([
      { deliverableId: d1.id, orderId: o1.id, userId: buyerId, reason: "Fictional claim", status: "open" },
      { deliverableId: d1.id, orderId: o1.id, userId: buyerId, reason: "Fictional closed claim", status: "denied" },
    ] as never);

    const [server] = await db.insert(s.supportServers).values({ guildId: "g-test", name: "Fictional server" } as never).returning();
    const tickets = await db
      .insert(s.supportTickets)
      .values([
        { serverId: server.id, channelId: "c1", name: "t1", status: "escalated" },
        { serverId: server.id, channelId: "c2", name: "t2", status: "active" },
        { serverId: server.id, channelId: "c3", name: "t3", status: "active" },
      ] as never)
      .returning();
    await db.insert(s.supportDrafts).values([
      { ticketId: tickets[0].id, replyToMessageId: "m1", body: "x", escalate: true }, // same ticket, counted once
      { ticketId: tickets[1].id, replyToMessageId: "m2", body: "x", escalate: true },
      { ticketId: tickets[2].id, replyToMessageId: "m3", body: "x" },
      { ticketId: tickets[2].id, replyToMessageId: "m4", body: "x", status: "sent" },
    ] as never);

    const affUser = (await db.insert(s.users).values({ email: "owner-ux-aff@example.test" } as never).returning())[0];
    const [aff] = await db.insert(s.affiliates).values({ userId: affUser.id, code: "FICT" } as never).returning();
    await db.insert(s.affiliateCommissions).values([
      { affiliateId: aff.id, orderId: o1.id, amountCents: 2500, status: "pending" },
      { affiliateId: aff.id, orderId: o2.id, amountCents: 2500, status: "approved" },
      { affiliateId: aff.id, orderId: o3.id, amountCents: 2500, status: "paid" },
    ] as never);

    const d = await dashboardData(db);
    const q = (k: string) => d.queue.find((i) => i.key === k)?.count;
    expect(q("claims")).toBe(1);
    expect(q("support")).toBe(2);
    expect(q("bot-replies")).toBe(1);
    expect(q("commissions")).toBe(1);
    expect(q("commissions-pay")).toBe(1);
    const rows = await allOrderRows(db);
    expect(q("wholesale-owed")).toBe(rows.filter((r) => r.type !== "site" && (r.outstanding ?? 0) > 0).length);
    expect(q("wholesale-owed")).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ */
/* Menus and old routes                                                */
/* ------------------------------------------------------------------ */

const APP = join(process.cwd(), "src", "app");
const pageFor = (href: string) => join(APP, navPath(href), "page.tsx");

describe("Every menu link opens a real page", () => {
  const all = [...PRIMARY_NAV, ASK_NAV, ...MORE_NAV, ...NEW_ACTIONS, ...NEW_MANUAL_ACTIONS, ...INVENTORY_TABS, ...ORDERS_TABS];
  test.each(all.map((i) => [i.label, i.href]))("%s (%s)", (_label, href) => {
    expect(existsSync(pageFor(href))).toBe(true);
  });

  test("the primary menu is exactly the six areas, with one Ask", () => {
    expect(PRIMARY_NAV.map((i) => i.label)).toEqual(["Overview", "Orders", "Partners", "Inventory", "Finances", "Support"]);
    expect(all.filter((i) => i.label === "Ask").length).toBe(1);
    expect(MORE_NAV.map((i) => i.label)).toEqual(expect.arrayContaining(["Affiliates", "Promo codes", "Testimonials", "Daily Ops archive"]));
  });

  test("anchors in the New menu exist on their pages", () => {
    for (const item of [...NEW_ACTIONS, ...NEW_MANUAL_ACTIONS]) {
      const hash = item.href.split("#")[1];
      if (!hash) continue;
      expect(readFileSync(pageFor(item.href), "utf8")).toContain(`id="${hash}"`);
    }
  });

  test("the old Operations page sends people to the Overview", async () => {
    const { default: OperationsPage } = await import("@/app/admin/operations/page");
    expect(() => OperationsPage()).toThrow("REDIRECT /admin");
  });

  test("historical forms and pages are still there", () => {
    for (const p of ["/admin/daily-operations", "/admin/records", "/admin/orders/failed", "/admin/claims", "/admin/allocations/[kind]/[id]", "/admin/orders/[orderCode]"]) {
      expect(existsSync(pageFor(p))).toBe(true);
    }
    const records = readFileSync(pageFor("/admin/records"), "utf8");
    for (const form of ["ManualOrderForm", "BulkSaleForm", "OverviewReplacementForm", "EditManualOrderButton", "EditBulkSaleButton", "deleteReplacement", "markDuplicateReviewedAction"]) {
      expect(records).toContain(form);
    }
  });
});
