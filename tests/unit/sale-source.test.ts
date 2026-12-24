import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The real checkout, paid step, admin actions and Stripe webhook on an
// in-memory database with made-up people. Nothing is sent or charged.
const h = vi.hoisted(() => ({
  db: null as unknown as Database,
  session: null as null | { user: { id: string; email: string; role?: string } },
  cookies: {} as Record<string, string>,
  event: null as unknown,
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/payments/blitz", () => ({ blitzLive: async () => true, cardState: async () => "on" }));
vi.mock("@/lib/promo-status", () => ({ activePromoCodes: async () => ({}) }));
vi.mock("@/lib/payments/provider", () => ({ getProvider: () => ({ initiate: async (o: { id: string }) => ({ redirectUrl: `/paid/${o.id}` }) }) }));
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => ({ webhooks: { constructEvent: () => h.event } }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (h.cookies[n] ? { value: h.cookies[n] } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (u: string) => {
    throw new Error(`REDIRECT ${u}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { env } from "@/lib/env";
import { startCheckout } from "@/actions/checkout";
import { markOrderPaid } from "@/lib/payments/mark-paid";
import { deleteSiteOrder, moveOrderToBulk, updateSiteOrder } from "@/actions/admin/order-edits";
import { removeUnpaidOrder } from "@/actions/admin/orders";
import { addBulkSale, deleteBulkSale, updateBulkSale } from "@/actions/admin/bulk-sales";
import { addManualOrder, deleteManualOrder, updateManualOrder } from "@/actions/admin/manual-orders";
import { createSourceTag, setSourceTagActive, updateSaleSource } from "@/actions/admin/sources";
import { cancelWholesaleOrder, confirmWholesalePayment, createWholesaleOrder, type Deps } from "@/lib/wholesale/store";
import { CHANNELS } from "@/lib/sources/constants";
import { SRC_COOKIE, writeTouches } from "@/lib/sources/touch";
import { newOrders } from "@/lib/finance/reports";
import { saleFacts } from "@/lib/sources/report";
import { POST as stripeWebhook } from "@/app/api/webhooks/stripe/route";

let db: Database;
let partnerId: string, coachId: string, productId: string, liveTag: string, postTag: string;
const user: Record<string, { id: string; email: string; role?: string }> = {};
const secs = () => Math.floor(Date.now() / 1000);
const viaTag = (first: string, last = first) => writeTouches({ first: { kind: "tag", tag: first, at: secs() - 100 }, last: { kind: "tag", tag: last, at: secs() - 50 } });
const form = (o: Record<string, string | number>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, String(v));
  return fd;
};
const asAdmin = () => (h.session = { user: user.admin });
const sourceOf = async (col: "orderId" | "bulkSaleId" | "manualOrderId", id: string) => await db.select().from(s.saleSources).where(eq(s.saleSources[col], id));
const audits = (action: string, id: string) => db.select().from(s.auditLogs).where(and(eq(s.auditLogs.action, action), eq(s.auditLogs.entityId, id)));

async function buy(who: string, quantity = 1, o: { src?: string; code?: string; aff?: string; ref?: string; partnerLink?: string; pay?: boolean } = {}) {
  h.session = { user: user[who] };
  h.cookies = { ...(o.src ? { [SRC_COOKIE]: o.src } : {}), ...(o.aff ? { acc_aff: o.aff } : {}), ...(o.partnerLink ? { acc_ref: o.partnerLink } : {}) };
  const fd = form({ productSlug: "ss-p", quantity, email: user[who].email, method: "blitz", agreeTerms: "on", ...(o.code ? { referralCode: o.code } : {}), ...(o.ref ? { ref: o.ref } : {}) });
  const err = await startCheckout(null, fd).then((r) => new Error(JSON.stringify(r)), (e: Error) => e);
  const id = /REDIRECT \/paid\/(.+)/.exec(err.message)?.[1];
  if (!id) throw err;
  if (o.pay !== false) await markOrderPaid(id, { method: "blitz" });
  return (await db.query.orders.findFirst({ where: eq(s.orders.id, id) }))!;
}

let paidCheckout = false;
let n = 0;
const deps: Deps = {
  appUrl: "http://localhost",
  provider: {
    createCheckout: async () => ({ url: "https://pay.example.test/x", orderId: `bz-${++n}`, processor: "STRIPE", idempotencyKey: `k${n}` }),
    getStatus: async () => ({ status: paidCheckout ? "PAID" : "OPEN", amountMinorUnits: 150000, currency: "USD" }),
  },
};
async function link() {
  const r = await createWholesaleOrder(db, { partnerId, productId, quantity: 5, unitPriceCents: 30000, expectedTotalCents: 150000, currency: "USD", actorUserId: user.admin.id }, deps);
  if (!r.ok) throw new Error(r.error);
  return r.bulkSaleId;
}

async function seed(d: Database) {
  for (const k of ["admin", "partner", "coach", "affiliate", "shopper", "regular", "mover"]) {
    const [u] = await d.insert(s.users).values({ email: `ss-${k}@example.test`, role: k === "admin" ? "admin" : k === "partner" || k === "coach" ? "partner" : "customer" }).returning();
    user[k] = { id: u.id, email: u.email, role: u.role };
  }
  const [p] = await d.insert(s.products).values({ slug: "ss-p", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  productId = p.id;
  const org = async (who: string, code: string) => (await d.insert(s.partners).values({ userId: user[who].id, businessName: `${code} Org`, status: "approved", commissionRateBps: 1000, referralCode: code }).returning())[0].id;
  partnerId = await org("partner", "PILOT");
  coachId = await org("coach", "COACH");
  await d.insert(s.partnerPricingRules).values({ partnerId, productId, minQty: 5, unitPriceCents: 30000 });
  await d.insert(s.affiliates).values({ userId: user.affiliate.id, code: "AFFY", status: "active" } as never);
}

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  await seed(db);
  asAdmin();
  const make = async (channel: string, platform: string) => {
    const r = await createSourceTag(form({ label: `My ${channel}`, channel, platform }));
    if (!r.ok) throw new Error(r.error);
    return r.tag;
  };
  liveTag = await make("live", "tiktok");
  postTag = await make("post", "instagram");
}, 120_000);

beforeEach(() => {
  h.cookies = {};
  paidCheckout = false;
  asAdmin();
});

describe("a partner's link is remembered until checkout", () => {
  const rows = async (id: string) => ({
    partner: (await db.select().from(s.commissions).where(eq(s.commissions.orderId, id))).map((c) => [c.partnerId, c.amountCents]),
    affiliate: (await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, id))).map((c) => c.amountCents),
  });
  const visit = (url: string, cookie = "") => proxy(new NextRequest(`http://localhost${url}`, { headers: { "sec-fetch-dest": "document", ...(cookie ? { cookie } : {}) } })).cookies.get("acc_ref")?.value;

  test("the link sets it, plain pages leave it alone, a newer link replaces it, rubbish is ignored", () => {
    expect(visit(`/accounts?ref=${coachId}`)).toBe(coachId);
    expect(visit("/accounts/ss-p", `acc_ref=${coachId}`)).toBeUndefined();
    expect(visit(`/?ref=${partnerId}`, `acc_ref=${coachId}`)).toBe(partnerId);
    for (const bad of ["", "COACH", "%27%3B--", "x".repeat(300)]) expect(visit(`/accounts?ref=${bad}`)).toBeUndefined();
  });

  test("a buyer who browses first is credited to the partner, once", async () => {
    const o = await buy("shopper", 1, { partnerLink: visit(`/accounts?ref=${coachId}`) });
    expect(o).toMatchObject({ source: "referral", partnerId: coachId, affiliateId: null });
    expect(await rows(o.id)).toEqual({ partner: [[coachId, 5000]], affiliate: [] });
    await markOrderPaid(o.id, { method: "blitz" });
    expect((await rows(o.id)).partner).toHaveLength(1);
    expect((await sourceOf("orderId", o.id))[0]).toMatchObject({ lastChannel: "referral", knownBy: "tracked_link" });
  });

  test("an affiliate's link or code still comes first, and only one of them earns", async () => {
    for (const o of [{ aff: "AFFY" }, { code: "AFFY" }]) {
      const made = await buy("shopper", 1, { ...o, partnerLink: coachId });
      expect(made).toMatchObject({ partnerId: null, referralCode: "AFFY" });
      expect(await rows(made.id)).toEqual({ partner: [], affiliate: [expect.any(Number)] });
    }
  });

  test("partner prices, a partner's own link and a partner who is not approved earn nothing", async () => {
    expect(await rows((await buy("partner", 5, { partnerLink: coachId })).id)).toEqual({ partner: [], affiliate: [] });
    expect(await rows((await buy("coach", 1, { partnerLink: coachId })).id)).toEqual({ partner: [], affiliate: [] });
    expect(await rows((await buy("shopper", 1, { partnerLink: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).id)).toEqual({ partner: [], affiliate: [] });
    await db.update(s.partners).set({ status: "suspended" }).where(eq(s.partners.id, coachId));
    expect(await rows((await buy("shopper", 1, { partnerLink: coachId })).id)).toEqual({ partner: [], affiliate: [] });
    await db.update(s.partners).set({ status: "approved" }).where(eq(s.partners.id, coachId));
  });
});

describe("commission is separate", () => {
  /** Everything a commission is made of, without ids and times. */
  const credit = async (o: typeof s.orders.$inferSelect) => ({
    order: { source: o.source, partnerId: o.partnerId, affiliateId: o.affiliateId, referralCode: o.referralCode, totalCents: o.totalCents, unitPriceCents: o.unitPriceCents, discountCents: o.discountCents, paymentStatus: o.paymentStatus },
    affiliate: (await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id))).map((c) => [c.affiliateId, c.amountCents, c.status]),
    partner: (await db.select().from(s.commissions).where(eq(s.commissions.orderId, o.id))).map((c) => [c.partnerId, c.amountCents, c.status]),
  });

  test.each([
    ["a site order", "shopper", 1, {}, 0],
    ["an affiliate's typed code", "shopper", 2, { code: "AFFY" }, 1],
    ["an affiliate's link", "shopper", 1, { aff: "AFFY" }, 1],
    ["a partner's code", "shopper", 1, { code: "COACH" }, 1],
    ["a partner's ?ref=", "shopper", 1, { ref: "COACH-ID" }, 1],
    ["a partner's remembered link", "shopper", 1, { partnerLink: "COACH-ID" }, 1],
    ["a partner buying at the partner price with an affiliate's code", "partner", 5, { code: "AFFY" }, 0],
  ])("%s: the same rows whatever the source says, now or after an edit", async (_n, who, qty, opts, rows) => {
    const o = "ref" in opts ? { ref: coachId } : "partnerLink" in opts ? { partnerLink: coachId } : opts;
    const plain = await buy(who, qty, o);
    const want = await credit(plain);
    expect(want.affiliate.length + want.partner.length).toBe(rows);
    for (const src of [viaTag(liveTag), viaTag(postTag, "go-zzzzzz"), "garbage", `r..${secs()}~r..${secs()}`]) {
      expect(await credit(await buy(who, qty, { ...o, src }))).toEqual(want);
    }
    asAdmin();
    for (const channel of CHANNELS) {
      expect(await updateSaleSource("order", plain.id, form({ sourceChannel: channel, sourcePlatform: "tiktok" }))).toEqual({ ok: true });
      expect(await credit((await db.query.orders.findFirst({ where: eq(s.orders.id, plain.id) }))!)).toEqual(want);
    }
  });

  test("wholesale links never earn commission, whatever the source says", async () => {
    const before = [await db.$count(s.commissions), await db.$count(s.affiliateCommissions)];
    const id = await link();
    for (const channel of ["referral", "live", "unknown"]) expect((await updateSaleSource("bulk", id, form({ sourceChannel: channel }))).ok).toBe(true);
    paidCheckout = true;
    expect((await confirmWholesalePayment(db, id, deps)).kind).toBe("paid");
    expect([await db.$count(s.commissions), await db.$count(s.affiliateCommissions)]).toEqual(before);
  });
});

describe("site orders", () => {
  test("first and last touch are saved with the order, one row", async () => {
    const o = await buy("shopper", 1, { src: viaTag(liveTag, postTag) });
    expect(await sourceOf("orderId", o.id)).toMatchObject([
      { firstChannel: "live", firstPlatform: "tiktok", firstTag: liveTag, lastChannel: "post", lastPlatform: "instagram", lastTag: postTag, knownBy: "tracked_link", setBy: null, bulkSaleId: null, manualOrderId: null },
    ]);
  });

  test("a missing, broken or unknown tag is saved as unknown and checkout still works", async () => {
    for (const src of [undefined, "%%%", viaTag("live-nope99"), "x".repeat(4000)]) {
      const o = await buy("shopper", 1, { src });
      expect(await sourceOf("orderId", o.id)).toMatchObject([{ lastChannel: "unknown", firstChannel: null, lastTag: null, knownBy: "unknown" }]);
    }
  });

  test("a link that is switched off stops counting", async () => {
    await setSourceTagActive(postTag, false);
    const o = await buy("shopper", 1, { src: viaTag(postTag) });
    expect((await sourceOf("orderId", o.id))[0].lastChannel).toBe("unknown");
    asAdmin();
    await setSourceTagActive(postTag, true);
  });

  test("a code the form filled in from a link is not a typed code", async () => {
    const at = secs();
    const src = `r..${at}~r..${at}`;
    expect((await sourceOf("orderId", (await buy("shopper", 1, { src, aff: "AFFY", code: "AFFY" })).id))[0]).toMatchObject({ lastChannel: "referral", knownBy: "tracked_link" });
    expect((await sourceOf("orderId", (await buy("shopper", 1, { code: "AFFY" })).id))[0]).toMatchObject({ lastChannel: "referral", knownBy: "buyer_said" });
  });

  test("a refund, a cancelled order that is paid later and an amount edit all keep the row", async () => {
    const o = await buy("shopper", 1, { src: viaTag(liveTag), pay: false });
    const [before] = await sourceOf("orderId", o.id);
    asAdmin();
    expect((await removeUnpaidOrder(o.id)).ok).toBe(true);
    await markOrderPaid(o.id, { method: "blitz", allowCancelled: true, stripePaymentIntentId: "pi_made_up" });
    expect((await updateSiteOrder(o.id, form({ quantity: 2, total: 900 }))).ok).toBe(true);
    env.STRIPE_WEBHOOK_SECRET = "made-up";
    h.event = { id: "evt_1", type: "charge.refunded", data: { object: { payment_intent: "pi_made_up" } } };
    await stripeWebhook(new Request("http://localhost/x", { method: "POST", headers: { "stripe-signature": "x" }, body: "{}" }));
    env.STRIPE_WEBHOOK_SECRET = undefined;
    expect((await db.query.orders.findFirst({ where: eq(s.orders.id, o.id) }))!.paymentStatus).toBe("refunded");
    expect(await sourceOf("orderId", o.id)).toEqual([before]);
  });

  test("deleting an order removes its row, and the audit entry keeps what it said", async () => {
    const o = await buy("shopper", 1, { src: viaTag(liveTag) });
    asAdmin();
    expect((await deleteSiteOrder(o.id)).ok).toBe(true);
    expect(await sourceOf("orderId", o.id)).toEqual([]);
    expect((await audits("order.deleted", o.id))[0].metadata).toMatchObject({ saleSource: { channel: "live", tag: liveTag } });
  });
});

describe("moving a site order to bulk", () => {
  test("the same row moves, with both touches, the payment method and the account; nothing is doubled", async () => {
    const o = await buy("mover", 1, { src: viaTag(liveTag, postTag) });
    const [before] = await sourceOf("orderId", o.id);
    const total = await db.$count(s.saleSources);
    asAdmin();
    // A source sent with the move is ignored: the record moves as it is.
    expect((await moveOrderToBulk(o.id, form({ coachName: "Sample Coach", accounts: 1, revenue: 500, profit: 100, soldOn: "2026-12-20", sourceChannel: "other" }))).ok).toBe(true);
    const [bulk] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.coachName, "Sample Coach"));
    expect(await sourceOf("bulkSaleId", bulk.id)).toEqual([{ ...before, orderId: null, bulkSaleId: bulk.id, movedPaymentMethod: "blitz", movedBuyerUserId: user.mover.id }]);
    expect(await db.$count(s.saleSources)).toBe(total);
    const sales = await newOrders(db);
    const fact = (await saleFacts(db, sales)).get(`bulk:${bulk.id}`);
    expect(fact).toMatchObject({ last: { channel: "post" }, first: { channel: "live" }, buyer: "wholesale", repeat: "new", pay: "blitz" });
    // The buyer's next order still knows about the one that was moved.
    const next = await buy("mover");
    expect((await saleFacts(db, await newOrders(db))).get(`retail:${next.id}`)!.repeat).toBe("repeat");
  });

  test("an older order with no row makes no row", async () => {
    const [o] = await db.insert(s.orders).values({ orderCode: "OLD-MOVE", userId: user.shopper.id, productId, quantity: 1, unitPriceCents: 50000, totalCents: 50000, paymentMethod: "zelle", paymentStatus: "paid", paidAt: new Date() }).returning();
    const total = await db.$count(s.saleSources);
    expect((await moveOrderToBulk(o.id, form({ coachName: "Old Coach", accounts: 1, revenue: 500, profit: 100, soldOn: "2026-12-20" }))).ok).toBe(true);
    expect(await db.$count(s.saleSources)).toBe(total);
  });
});

describe("sales typed in by hand", () => {
  const bulk = { coachName: "Hand Coach", accounts: 2, revenue: 800, profit: 200, soldOn: "2026-12-20" };
  const manual = { customerName: "Hand Buyer", amount: 500, soldOn: "2026-12-20", accounts: 1 };

  test("both start at unknown, can be set, changed and cleared, and each change is in the audit log", async () => {
    expect((await addBulkSale(form(bulk))).ok).toBe(true);
    expect((await addManualOrder(form(manual))).ok).toBe(true);
    const [b] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.coachName, bulk.coachName));
    const [m] = await db.select().from(s.manualOrders).where(eq(s.manualOrders.customerName, manual.customerName));
    const cases = [
      { col: "bulkSaleId" as const, id: b.id, save: (o: object) => updateBulkSale(b.id, form({ ...bulk, ...o })) },
      { col: "manualOrderId" as const, id: m.id, save: (o: object) => updateManualOrder(m.id, form({ ...manual, ...o })) },
    ];
    for (const { col, id, save } of cases) {
      expect(await sourceOf(col, id)).toMatchObject([{ lastChannel: "unknown", knownBy: "unknown", setBy: user.admin.id }]);
      // Other fields can change without touching the source.
      expect((await save({ notes: "x" })).ok).toBe(true);
      expect((await save({ sourceChannel: "unknown" })).ok).toBe(true);
      expect(await audits("sale_source.updated", id)).toHaveLength(0);
      expect((await save({ sourceChannel: "outreach", sourcePlatform: "imessage", sourceKnownBy: "buyer_said" })).ok).toBe(true);
      expect(await sourceOf(col, id)).toMatchObject([{ lastChannel: "outreach", lastPlatform: "imessage", knownBy: "buyer_said" }]);
      // A picked link decides the source and platform.
      expect((await save({ sourceChannel: "outreach", sourcePlatform: "discord", sourceTag: liveTag })).ok).toBe(true);
      expect(await sourceOf(col, id)).toMatchObject([{ lastChannel: "live", lastPlatform: "tiktok", lastTag: liveTag, knownBy: "owner_chose" }]);
      expect((await save({ sourceChannel: "unknown", sourcePlatform: "discord", sourceTag: liveTag })).ok).toBe(true);
      expect(await sourceOf(col, id)).toMatchObject([{ lastChannel: "unknown", lastPlatform: null, lastTag: null, knownBy: "unknown" }]);
      const log = await audits("sale_source.updated", id);
      expect(log).toHaveLength(3);
      expect(log.every((l) => l.actorUserId === user.admin.id)).toBe(true);
      for (const bad of [{ sourceChannel: "nope" }, { sourceChannel: "live", sourcePlatform: "nope" }, { sourceChannel: "live", sourceTag: "live-nope99" }]) {
        expect((await save({ ...bad, notes: "must not be saved" })).ok).toBe(false);
      }
    }
    expect((await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, b.id)))[0].notes).not.toBe("must not be saved");
    expect((await deleteBulkSale(b.id)).ok).toBe(true);
    expect((await deleteManualOrder(m.id)).ok).toBe(true);
    expect([...(await sourceOf("bulkSaleId", b.id)), ...(await sourceOf("manualOrderId", m.id))]).toEqual([]);
    expect((await audits("bulk_sale.delete", b.id))[0].metadata).toMatchObject({ saleSource: { channel: "unknown" } });
  });

  test("saving a tracked order's form unchanged keeps it tracked; correcting it keeps the first touch", async () => {
    const o = await buy("shopper", 1, { src: viaTag(liveTag) });
    asAdmin();
    const [before] = await sourceOf("orderId", o.id);
    await updateSaleSource("order", o.id, form({ sourceChannel: "live", sourcePlatform: "tiktok", sourceTag: liveTag, sourceKnownBy: "tracked_link" }));
    expect(await sourceOf("orderId", o.id)).toEqual([before]);
    await updateSaleSource("order", o.id, form({ sourceChannel: "outreach", sourcePlatform: "discord" }));
    expect((await sourceOf("orderId", o.id))[0]).toMatchObject({ firstChannel: "live", firstTag: liveTag, lastChannel: "outreach", lastTag: null, lastAt: null, knownBy: "owner_chose", setBy: user.admin.id });
  });

  test("a sale with no row stays not recorded: nothing is made for it, and its other fields still save", async () => {
    const [m] = await db.insert(s.manualOrders).values({ customerName: "Before", amountCents: 1000, soldAt: new Date() }).returning();
    expect((await updateManualOrder(m.id, form({ ...manual, customerName: "Before", notes: "ok" }))).ok).toBe(true);
    expect((await updateManualOrder(m.id, form({ ...manual, sourceChannel: "live" }))).ok).toBe(false);
    expect((await updateSaleSource("manual", m.id, form({ sourceChannel: "live" }))).ok).toBe(false);
    expect(await sourceOf("manualOrderId", m.id)).toEqual([]);
  });

  test("only an admin can change a source or make a link", async () => {
    h.session = { user: user.shopper };
    await expect(updateSaleSource("order", "x", form({ sourceChannel: "live" }))).rejects.toThrow("NOT_FOUND");
    await expect(createSourceTag(form({ label: "abc", channel: "live" }))).rejects.toThrow("NOT_FOUND");
  });
});

describe("wholesale links", () => {
  test("recorded as the partner relationship; cancelling keeps the row", async () => {
    const id = await link();
    const [row] = await sourceOf("bulkSaleId", id);
    expect(row).toMatchObject({ lastChannel: "wholesale", knownBy: "shop_record", firstChannel: null });
    expect((await cancelWholesaleOrder(db, id, user.admin.id, deps)).ok).toBe(true);
    expect(await sourceOf("bulkSaleId", id)).toEqual([row]);
  });
});

describe("the database itself", () => {
  test("refuses a second row for a sale, a row for no sale or two, and a value not on the list", async () => {
    const o = await buy("shopper");
    const id = await link();
    for (const v of [{ orderId: o.id }, {}, { orderId: o.id, bulkSaleId: id }, { bulkSaleId: id, lastChannel: "nope" }]) {
      await expect(db.insert(s.saleSources).values(v)).rejects.toThrow();
    }
  });

  test("the migration changes nothing on sales that were already there, and they have no source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drizzle-"));
    try {
      cpSync("drizzle", dir, { recursive: true });
      const file = join(dir, "meta/_journal.json");
      const journal = JSON.parse(readFileSync(file, "utf8"));
      journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 30);
      writeFileSync(file, JSON.stringify(journal));
      const old = drizzle(new PGlite(), { schema: s }) as unknown as Database;
      await migrate(old as never, { migrationsFolder: dir });
      const keep = { ...user };
      const ids = [partnerId, coachId, productId];
      await seed(old);
      // Plain SQL with that version's own columns: orders gained the delivery estimate later.
      await old.execute(sql`insert into orders (id, order_code, user_id, product_id, quantity, unit_price_cents, total_cents, payment_method, payment_status, paid_at) values ('old-1', 'OLD-1', ${user.shopper.id}, ${productId}, 1, 1, 1, 'zelle', 'paid', now())`);
      const oldOrders = async () => (await old.execute(sql`select to_jsonb(o) - 'eta_min_days' - 'eta_max_days' - 'eta_hours' as o from orders o`)).rows;
      await old.insert(s.bulkSales).values({ coachName: "Old", accounts: 1, revenueCents: 1, profitCents: 1, soldAt: new Date() });
      await old.insert(s.manualOrders).values({ customerName: "Old", amountCents: 1, soldAt: new Date() });
      Object.assign(user, keep);
      [partnerId, coachId, productId] = ids;
      const all = async () => JSON.stringify([await oldOrders(), await old.select().from(s.bulkSales), await old.select().from(s.manualOrders), await old.select().from(s.partners), await old.select().from(s.affiliates)]);
      const before = await all();
      await migrate(old as never, { migrationsFolder: "drizzle" });
      expect(before).toContain("OLD-1");
      expect(await all()).toBe(before);
      expect(await old.select({ min: s.orders.etaMinDays, max: s.orders.etaMaxDays, hours: s.orders.etaHours }).from(s.orders)).toEqual([{ min: null, max: null, hours: null }]);
      expect(await old.$count(s.saleSources)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // Last: it takes the table away.
  test("with the table missing altogether, checkout, commissions and payment links still work", async () => {
    await db.execute(sql`alter table sale_sources rename to gone_a`);
    await db.execute(sql`alter table source_tags rename to gone_b`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const o = await buy("shopper", 1, { src: viaTag(liveTag), code: "AFFY" });
    expect(o.paymentStatus).toBe("paid");
    expect(await db.select().from(s.affiliateCommissions).where(eq(s.affiliateCommissions.orderId, o.id))).toHaveLength(1);
    expect(await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, await link()))).toHaveLength(1);
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
    await db.execute(sql`alter table gone_a rename to sale_sources`);
    await db.execute(sql`alter table gone_b rename to source_tags`);
  });
});
