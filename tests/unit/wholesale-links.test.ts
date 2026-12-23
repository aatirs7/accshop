import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, count, eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database for everything, including the reporting
// queries, the webhook and the pay routes that read the shared `db`. No real
// record is read or changed, no card is charged and nothing is sent.
const h = vi.hoisted(() => ({ db: null as unknown as Database, adminId: "" }));
const { sendEmail, sendPushToAdmins } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  sendPushToAdmins: vi.fn<(p: { title: string; body: string; url?: string }) => Promise<void>>(async () => {}),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins }));
vi.mock("@/lib/auth-helpers", () => ({ requireAdmin: async () => ({ id: h.adminId, role: "admin" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { encryptCredential } from "@/lib/crypto/credentials";
import { formatMoney } from "@/lib/format";
import { REVIEW_CHECKS, approveStock, saveIntakeBatch, setReviewCheck, type ReviewCheck } from "@/lib/inventory/store";
import { assignStock, availableStockOptions, markAccountDelivered, recordReplacement, setUpSlots, slotsForParent, warrantyEndsAt } from "@/lib/inventory/slots";
import { bulkSalesSummary, legacyTotals } from "@/lib/db/queries/reporting";
import { NEW_ORDERS_FROM, newOrders, supplierFinance } from "@/lib/finance/reports";
import { overviewProfit, sumProfit } from "@/lib/finance/profit";
import {
  acceptReviewedPayment,
  cancelWholesaleOrder,
  checkWholesaleOrder,
  closeReview,
  confirmWholesalePayment,
  createWholesaleOrder,
  openWholesaleCheckout,
  publicOrderByToken,
  recordPrepaidDelivery,
  sweepWholesaleOrders,
  wholesaleDetail,
  type CreateInput,
  type Deps,
  type Processor,
} from "@/lib/wholesale/store";
import { deleteBulkSale, updateBulkSale } from "@/actions/admin/bulk-sales";
import { createWholesaleLinkAction } from "@/actions/admin/wholesale";
import { POST as webhookPOST } from "@/app/api/blitz/webhook/route";
import { POST as payPOST } from "@/app/pay/w/[token]/checkout/route";
import { GET as returnGET } from "@/app/pay/w/[token]/return/route";

/**
 * Wholesale payment links, end to end, on fictional partners, suppliers and
 * placeholder accounts with a pretend card processor. Each check records
 * expected against actual in `evidence`, saved when WHOLESALE_OUT is set.
 */

let db: Database;
let adminId: string, productId: string, supplierId: string, partnerId: string, pendingPartnerId: string;
let seq = 0;
const evidence: { scenario: string; check: string; expected: string; actual: string }[] = [];

const T0 = new Date("2026-12-20T15:00:00Z");
const DAY = 86_400_000;
const at = (ms: number) => vi.setSystemTime(new Date(T0.getTime() + ms));
const WEBHOOK_SECRET = "whsec_fixture_only";

function check(scenario: string, label: string, expected: number | string | boolean, actual: number | string | boolean, money = false) {
  const fmt = (v: number | string | boolean) => (typeof v === "number" && money ? formatMoney(v) : String(v));
  evidence.push({ scenario, check: label, expected: fmt(expected), actual: fmt(actual) });
  expect(actual, `${scenario}: ${label}`).toBe(expected);
}

// ---------------------------------------------------------------------------
// A pretend Blitz: the two calls the feature makes, and nothing else.
// ---------------------------------------------------------------------------
type FakeOrder = { status: string; amount: number; currency: string; key: string; ref: string };
const blitz = {
  orders: new Map<string, FakeOrder>(),
  byKey: new Map<string, string>(),
  n: 0,
  statusCalls: 0,
  refuse: new Set<Processor>(),
  down: false,
  bodies: [] as Record<string, unknown>[],
  create(input: { orderCode: string; totalCents: number; returnUrl: string; only?: Processor; suffix?: string }) {
    const processor: Processor = input.only ?? "STRIPE";
    if (this.down) throw Object.assign(new Error("Blitz 503: unavailable"), { status: 503 });
    if (this.refuse.has(processor)) throw Object.assign(new Error("Blitz 409: Card checkout is not currently available"), { status: 409 });
    const key = `${input.orderCode.replace(/[^A-Z0-9]/gi, "")}a${input.totalCents}${processor === "STRIPE" ? "" : `p${processor[0]}`}${input.suffix ?? ""}`;
    let id = this.byKey.get(key);
    if (!id) {
      id = `bo_${++this.n}`;
      this.byKey.set(key, id);
      this.orders.set(id, { status: "PENDING", amount: input.totalCents, currency: "USD", key, ref: input.orderCode });
    }
    return { url: `https://pay.blitz.test/c/${id}`, orderId: id, processor, idempotencyKey: key };
  },
  status(orderId: string) {
    this.statusCalls++;
    const o = this.orders.get(orderId);
    if (!o) throw new Error("Blitz 404: no such order");
    return { status: o.status, amountMinorUnits: o.amount, currency: o.currency };
  },
  pay(orderId: string, amount?: number, currency = "USD") {
    const o = this.orders.get(orderId)!;
    o.status = "PAID";
    if (amount != null) o.amount = amount;
    o.currency = currency;
  },
};

const deps: Deps = {
  appUrl: "https://accshopp.test",
  provider: {
    createCheckout: async (input) => {
      // Mirror the one refusal fallback the real call makes when no processor is forced.
      const i = { ...input, suffix: input.attempt && input.attempt > 1 ? `n${input.attempt}` : "" };
      try {
        return blitz.create(i);
      } catch (e) {
        if (input.only || (e as { status?: number }).status !== 409) throw e;
        return blitz.create({ ...i, only: "PAYPAL" });
      }
    },
    getStatus: async (orderId) => blitz.status(orderId),
  },
};

// The routes use the real Blitz client, so the network is pretend too.
function stubFetch() {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    try {
      if (u.endsWith("/api/commerce/integration/checkout")) {
        const body = JSON.parse(String(init.body));
        blitz.bodies.push(body);
        // The pretend Blitz keys its orders by the idempotency key it is sent, like the real one.
        const base = `${String(body.externalOrderRef).replace(/[^A-Z0-9]/gi, "")}a${body.amountMinorUnits}${body.provider === "STRIPE" ? "" : `p${body.provider[0]}`}`;
        const r = blitz.create({ orderCode: body.externalOrderRef, totalCents: Number(body.amountMinorUnits), returnUrl: body.returnUrl, only: body.provider, suffix: String(body.idempotencyKey).slice(base.length) });
        if (r.idempotencyKey !== body.idempotencyKey) return json({ message: "unexpected idempotency key" }, 400);
        return json({ success: true, data: { orderId: r.orderId, redirectUrl: r.url } });
      }
      const m = u.match(/\/api\/commerce\/checkout\/orders\/([^/]+)\/status$/);
      if (m) return json({ success: true, data: blitz.status(decodeURIComponent(m[1])) });
    } catch (e) {
      return json({ message: (e as Error).message }, (e as { status?: number }).status ?? 404);
    }
    return json({ message: "unexpected call" }, 500);
  });
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "ws-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  h.adminId = a.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "ws-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Fictional Supplier", defaultCostCents: 20000 } as never).returning();
  supplierId = sup.id;
  const [coach] = await db.insert(s.users).values({ email: "ws-coach@example.test", role: "partner" }).returning();
  // A commission rate is set on purpose: a payment link must still earn none.
  const [pt] = await db.insert(s.partners).values({ userId: coach.id, businessName: "Fictional Coach Co", status: "approved", commissionRateBps: 1000, referralCode: "WSCOACH" }).returning();
  partnerId = pt.id;
  const [other] = await db.insert(s.users).values({ email: "ws-pending@example.test" }).returning();
  const [pp] = await db.insert(s.partners).values({ userId: other.id, businessName: "Suspended Coach", status: "suspended" } as never).returning();
  pendingPartnerId = pp.id;

  // What was already in the books before any payment link existed.
  await db.insert(s.bulkSales).values({ coachName: "Legacy Coach", accounts: 10, revenueCents: 300000, profitCents: 90000, soldAt: new Date("2026-12-02T12:00:00Z"), createdAt: new Date("2026-12-02T12:00:00Z") });
  await db.insert(s.bulkSales).values({ coachName: "Hand Entered Coach", accounts: 2, revenueCents: 60000, profitCents: 0, soldAt: new Date("2026-12-18T12:00:00Z"), createdAt: new Date("2026-12-18T12:00:00Z") });
  const [buyer] = await db.insert(s.users).values({ email: "ws-buyer@example.test" }).returning();
  const [o] = await db
    .insert(s.orders)
    .values({ orderCode: "ACC-RETAIL", userId: buyer.id, productId, quantity: 1, unitPriceCents: 50000, totalCents: 50000, paymentMethod: "blitz", paymentStatus: "paid", paidAt: new Date("2026-12-19T12:00:00Z"), createdAt: new Date("2026-12-19T12:00:00Z") } as never)
    .returning();
  await db.insert(s.payments).values({ orderId: o.id, method: "blitz", amountCents: 50000 });
  await db.insert(s.deliverables).values({ orderId: o.id, status: "pending", costCents: 20000, supplierId });
  // And a paid site order from before the cutoff, which lives in the legacy totals.
  const [old] = await db
    .insert(s.orders)
    .values({ orderCode: "ACC-LEGACY", userId: buyer.id, productId, quantity: 2, unitPriceCents: 50000, totalCents: 100000, paymentMethod: "paypal", paymentStatus: "paid", paidAt: new Date("2026-12-03T12:00:00Z"), createdAt: new Date("2026-12-03T12:00:00Z") } as never)
    .returning();
  await db.insert(s.payments).values({ orderId: old.id, method: "paypal", amountCents: 100000 });
  await db.insert(s.deliverables).values([{ orderId: old.id, status: "delivered" }, { orderId: old.id, status: "delivered" }]);

  // A saved Blitz box with test-only key material, as the CRM stores it.
  const enc = encryptCredential({ fields: [{ label: "apiKey", value: "bk_test_fixturefixture" }, { label: "webhookSecret", value: WEBHOOK_SECRET }] }, "payment-settings:blitz");
  await db.insert(s.paymentSettings).values({ id: "blitz", enabled: false, processor: "STRIPE", keyHint: "…ture", keyMode: "test", hasWebhookSecret: true, secretCiphertext: enc.ciphertext, secretIv: enc.iv, secretAuthTag: enc.authTag, keyVersion: enc.keyVersion });
  stubFetch();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (process.env.WHOLESALE_OUT) writeFileSync(process.env.WHOLESALE_OUT, JSON.stringify(evidence, null, 1));
});

const input = (over: Partial<CreateInput> = {}): CreateInput => ({
  partnerId,
  productId,
  quantity: 5,
  unitPriceCents: 29000,
  expectedTotalCents: 145000,
  currency: "USD",
  buyerEmail: null,
  expiresInDays: 7,
  actorUserId: adminId,
  requestKey: `req-${++seq}-fixture`,
  ...over,
});

async function make(over: Partial<CreateInput> = {}) {
  const r = await createWholesaleOrder(db, input(over), deps);
  if (!r.ok) throw new Error(r.error);
  const [attempt] = await db.select().from(s.bulkPaymentAttempts).where(eq(s.bulkPaymentAttempts.bulkSaleId, r.bulkSaleId));
  return { ...r, id: r.bulkSaleId, blitzId: attempt.blitzOrderId };
}

async function stock(qty: number) {
  const rows = Array.from({ length: qty }, () => {
    const k = ++seq;
    return { username: `wsfict${k}`, accountPassword: ["fixture", "pw", k].join("-"), contact: `wsfict${k}@mail.test`, codeMethod: "code_link", codeLink: `https://codes.test/${k}`, mailboxConfirmed: true };
  });
  const res = await saveIntakeBatch(db, { supplierId, productId, rows });
  const ids = res.map((r) => {
    if (!r.ok) throw new Error(r.errors.join(", "));
    return r.id;
  });
  for (const id of ids) {
    for (const c of Object.keys(REVIEW_CHECKS) as ReviewCheck[]) await setReviewCheck(db, id, c, true);
    expect(await approveStock(db, id, adminId)).toBe(true);
  }
  return ids;
}

const statusOf = async (id: string) => (await db.select({ st: s.bulkSales.paymentStatus }).from(s.bulkSales).where(eq(s.bulkSales.id, id)))[0].st;
const events = async (id: string, type: string) =>
  Number((await db.select({ n: count() }).from(s.bulkPaymentEvents).where(and(eq(s.bulkPaymentEvents.bulkSaleId, id), eq(s.bulkPaymentEvents.type, type))))[0].n);
const rows = async (table: PgTable) => {
  const r = (await db.select({ n: count() }).from(table as never)) as { n: number }[];
  return Number(r[0].n);
};

/** Every figure the admin reads money from, taken from the real report functions. */
async function books() {
  const legacy = await legacyTotals({ createdBefore: NEW_ORDERS_FROM });
  const fresh = await newOrders(db);
  const o = overviewProfit(legacy, sumProfit(fresh));
  const bulk = await bulkSalesSummary();
  const sup = (await supplierFinance(db)).find((x) => x.supplierId === supplierId)!;
  return {
    legacy: JSON.stringify(legacy),
    revenue: o.revenueCents,
    contribution: o.contributionCents,
    bulkOrders: o.orders.bulk,
    siteOrders: o.orders.site,
    accounts: o.orders.accounts,
    bulkSummaryRevenue: bulk.revenueCents,
    bulkSummarySales: bulk.saleCount,
    supplierCostOnOrders: sup.assignedCostCents,
    supplierAccountsUsed: sup.accountsUsed,
    supplierHeld: sup.heldUnpaidUnits,
    siteOrderRows: await rows(s.orders),
    paymentRows: await rows(s.payments),
    deliverableRows: await rows(s.deliverables),
    commissionRows: await rows(s.commissions),
    affiliateCommissionRows: await rows(s.affiliateCommissions),
  };
}

function signed(body: string, opts: { secret?: string; ts?: number; deliveryId?: string; event?: string } = {}) {
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", opts.secret ?? WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
  return new Request("https://accshopp.test/api/blitz/webhook", {
    method: "POST",
    body,
    headers: {
      "x-blitz-signature": sig,
      "x-blitz-timestamp": ts,
      "x-blitz-event": opts.event ?? "checkout.completed",
      ...(opts.deliveryId ? { "x-blitz-delivery-id": opts.deliveryId } : {}),
    },
  });
}

let base: Awaited<ReturnType<typeof books>>;

describe("1. creating a payment link", () => {
  const S = "1 create link";
  test("the server checks every input before a link exists", async () => {
    base = await books();
    const bad = async (over: Partial<CreateInput>) => {
      const r = await createWholesaleOrder(db, input(over), deps);
      return r.ok ? "created" : "refused";
    };
    check(S, "total that is not quantity times unit price", "refused", await bad({ expectedTotalCents: 144900 }));
    check(S, "partner that is not approved", "refused", await bad({ partnerId: pendingPartnerId }));
    check(S, "currency other than USD", "refused", await bad({ currency: "EUR" }));
    check(S, "quantity of zero", "refused", await bad({ quantity: 0, expectedTotalCents: 0 }));
    check(S, "unit price of zero", "refused", await bad({ unitPriceCents: 0, expectedTotalCents: 0 }));
    check(S, "bulk orders made by the refused attempts", 0, (await rows(s.bulkPaymentLinks)));
    check(S, "checkouts opened at the processor by the refused attempts", 0, blitz.n);
  });

  test("one pending bulk order with slots, a private link and a locked total", async () => {
    const key = "req-double-submit";
    const first = await createWholesaleOrder(db, input({ requestKey: key, buyerEmail: "Coach@Example.test" }), deps);
    const again = await createWholesaleOrder(db, input({ requestKey: key }), deps);
    if (!first.ok || !again.ok) throw new Error("create failed");
    check(S, "same form sent twice makes one order", true, first.bulkSaleId === again.bulkSaleId && Boolean(again.already));
    const d = (await wholesaleDetail(db, first.bulkSaleId))!;
    check(S, "payment status when created", "unpaid", d.status);
    check(S, "amount", 145000, d.totalCents, true);
    check(S, "currency", "USD", d.currency);
    check(S, "account slots made with the order", 5, (await slotsForParent(db, "bulk", first.bulkSaleId)).length);
    check(S, "order code format", true, /^WS-[0-9A-Z]{8}$/.test(d.orderCode));
    check(S, "private link is long and unguessable", true, first.token.length >= 43);
    check(S, "provider reference on file", 1, d.attempts.length);
    const pub = (await publicOrderByToken(db, first.token))!;
    check(S, "link page shows the same total", 145000, pub.totalCents, true);
    check(S, "link page for a made-up address", true, (await publicOrderByToken(db, "x".repeat(43))) === null);
    // The database itself refuses a total that isn't quantity times unit price.
    const tamper = await db.update(s.bulkPaymentLinks).set({ totalCents: 100 }).where(eq(s.bulkPaymentLinks.bulkSaleId, first.bulkSaleId)).then(() => "changed", () => "refused");
    check(S, "changing the stored total directly", "refused", tamper);
    const audit = await db.select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, first.bulkSaleId), eq(s.auditLogs.action, "bulk_order.payment_link_created")));
    check(S, "audit entry for the new link", 1, audit.length);
    check(S, "audit entry holds no link and no email", false, JSON.stringify(audit[0].metadata).includes(first.token) || /@/.test(JSON.stringify(audit[0].metadata)));
    await cancelWholesaleOrder(db, first.bulkSaleId, adminId, deps);
  });

  test("locked: can't be edited, removed or given extra slots like a hand-entered bulk order", async () => {
    const o = await make();
    const fd = new FormData();
    for (const [k, v] of Object.entries({ coachName: "X", accounts: "9", revenue: "1", profit: "0", soldOn: "2026-12-20" })) fd.set(k, v);
    check(S, "Edit on a payment link order", false, (await updateBulkSale(o.id, fd)).ok);
    check(S, "Remove on a payment link order", false, (await deleteBulkSale(o.id)).ok);
    check(S, "more slots than the locked quantity", false, (await setUpSlots(db, { kind: "bulk", parentId: o.id, count: 6 })).ok);
    const [d] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, o.id));
    check(S, "revenue after the refused edit", 145000, d.revenueCents, true);
    await cancelWholesaleOrder(db, o.id, adminId, deps);
  });
});

describe("2. five units, one already delivered, then paid exactly", () => {
  const S = "2 five units, one delivered";
  let o: Awaited<ReturnType<typeof make>>;
  let slotIds: string[];
  let stockIds: string[];
  const handedOver = new Date("2026-12-15T16:00:00Z");

  test("unpaid: nothing counts, stock can be held, delivery is refused", async () => {
    o = await make();
    slotIds = (await slotsForParent(db, "bulk", o.id)).map((x) => x.id);
    stockIds = await stock(5);
    const before = await books();
    check(S, "paid revenue while unpaid", base.revenue, before.revenue, true);
    check(S, "profit while unpaid", base.contribution, before.contribution, true);
    check(S, "paid bulk sales while unpaid", base.bulkOrders, before.bulkOrders);
    check(S, "accounts sold while unpaid", base.accounts, before.accounts);
    check(S, "bulk summary revenue while unpaid", base.bulkSummaryRevenue, before.bulkSummaryRevenue, true);
    check(S, "commissions while unpaid", 0, before.commissionRows + before.affiliateCommissionRows);

    check(S, "hold approved stock for slot 1 before payment", true, (await assignStock(db, { ref: { slotId: slotIds[0] }, stockAccountId: stockIds[0], actorUserId: adminId })).ok);
    check(S, "hold approved stock for slot 2 before payment", true, (await assignStock(db, { ref: { slotId: slotIds[1] }, stockAccountId: stockIds[1], actorUserId: adminId })).ok);
    check(S, "Mark this account delivered while unpaid", false, (await markAccountDelivered(db, { ref: { slotId: slotIds[1] }, at: new Date() })).ok);
    const held = await books();
    check(S, "held stock counted as cost on orders while unpaid", base.supplierCostOnOrders, held.supplierCostOnOrders, true);
    check(S, "held stock shown as held for unpaid links", 2, held.supplierHeld);
  });

  test("the audited exception records the unit that was already handed over", async () => {
    const tryIt = (over: object) => recordPrepaidDelivery(db, { slotId: slotIds[0], at: handedOver, reason: "Handed to the student before the invoice was raised", confirmed: true, actorUserId: adminId, ...over });
    check(S, "exception without the confirmation tick", false, (await tryIt({ confirmed: false })).ok);
    check(S, "exception without a reason", false, (await tryIt({ reason: " " })).ok);
    check(S, "exception with a future date", false, (await tryIt({ at: new Date(Date.now() + DAY) })).ok);
    check(S, "exception on a slot with no stock assigned", false, (await tryIt({ slotId: slotIds[4] })).ok);
    check(S, "exception with tick, reason and the real date", true, (await tryIt({})).ok);
    check(S, "exception a second time on the same unit", false, (await tryIt({ at: new Date("2026-12-10T16:00:00Z") })).ok);
    const slots = await slotsForParent(db, "bulk", o.id);
    check(S, "delivery date stored for the handed-over unit", handedOver.toISOString(), slots[0].deliveredAt!.toISOString());
    const ev = await db.select().from(s.bulkPaymentEvents).where(and(eq(s.bulkPaymentEvents.bulkSaleId, o.id), eq(s.bulkPaymentEvents.type, "delivered_before_payment")));
    check(S, "ledger entries for the exception", 1, ev.length);
    check(S, "ledger entry names the admin", adminId, ev[0].actorUserId ?? "");
    check(S, "ledger entry keeps the reason", true, JSON.stringify(ev[0].detail).includes("Handed to the student"));
    const audit = await db.select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, o.id), eq(s.auditLogs.action, "bulk_order.delivered_before_payment")));
    check(S, "audit entries for the exception", 1, audit.length);
    check(S, "the other held unit still cannot be delivered", false, (await markAccountDelivered(db, { ref: { slotId: slotIds[1] }, at: new Date() })).ok);
    check(S, "a replacement on the unpaid order", false, (await recordReplacement(db, { original: { slotId: slotIds[0] }, stockAccountId: stockIds[2], actorUserId: adminId })).ok);
    check(S, "still unpaid and uncounted", base.revenue, (await books()).revenue, true);
    check(S, "nothing emailed or pushed for the exception", 0, sendEmail.mock.calls.length + sendPushToAdmins.mock.calls.length);
  });

  test("exact payment settles once, however many times it is reported", async () => {
    const before = await books();
    const assignments = await rows(s.stockAssignments);
    blitz.pay(o.blitzId);
    at(60_000);
    // The return page, the webhook, the sweep and the admin button, together.
    const results = await Promise.all([
      confirmWholesalePayment(db, o.id, deps),
      confirmWholesalePayment(db, o.id, deps),
      checkWholesaleOrder(db, o.id, deps),
      sweepWholesaleOrders(db, deps),
      confirmWholesalePayment(db, o.id, deps),
    ]);
    const kinds = results.map((r) => ("kind" in r ? r.kind : `sweep:${r.paid}`));
    check(S, "callers that marked it paid", 1, kinds.filter((k) => k === "paid" || k === "sweep:1").length);
    for (let i = 0; i < 3; i++) await confirmWholesalePayment(db, o.id, deps);
    await sweepWholesaleOrders(db, deps);
    const hook1 = await webhookPOST(signed("{}", { deliveryId: "dlv-1" }));
    const hook2 = await webhookPOST(signed("{}", { deliveryId: "dlv-1" }));
    check(S, "signed webhook accepted", 200, hook1.status);
    check(S, "same webhook delivered again is seen as a repeat", true, (await hook2.json()).repeat);

    const after = await books();
    check(S, "payment status", "paid", (await statusOf(o.id)) ?? "");
    check(S, "paid events in the ledger", 1, await events(o.id, "paid"));
    check(S, "revenue added, once", 145000, after.revenue - before.revenue, true);
    check(S, "bulk summary revenue added, once", 145000, after.bulkSummaryRevenue - before.bulkSummaryRevenue, true);
    check(S, "paid bulk sales added", 1, after.bulkOrders - before.bulkOrders);
    check(S, "accounts sold added", 5, after.accounts - before.accounts);
    // 2 assigned at $200 actual, 3 not yet assigned at the $180 default.
    check(S, "profit added (revenue less stock cost)", 145000 - (2 * 20000 + 3 * 18000), after.contribution - before.contribution, true);
    check(S, "separate site orders created", 0, after.siteOrderRows - before.siteOrderRows);
    check(S, "site payment rows created", 0, after.paymentRows - before.paymentRows);
    check(S, "site account rows created", 0, after.deliverableRows - before.deliverableRows);
    check(S, "partner commissions created", 0, after.commissionRows);
    check(S, "affiliate commissions created", 0, after.affiliateCommissionRows);
    check(S, "stock movements caused by payment", 0, (await rows(s.stockAssignments)) - assignments);
    check(S, "bulk orders for this sale", 1, Number((await db.select({ n: count() }).from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.orderCode, o.orderCode)))[0].n));
    const second = await db.insert(s.bulkPaymentEvents).values({ bulkSaleId: o.id, type: "paid", amountCents: 145000 }).then(() => "inserted", () => "refused");
    check(S, "a second paid entry written straight to the database", "refused", second);
    const d = (await wholesaleDetail(db, o.id))!;
    check(S, "provider reference shown", o.blitzId, d.providerReference ?? "");
    check(S, "paid date shown", new Date(T0.getTime() + 60_000).toISOString(), d.paidAt!.toISOString());
    check(S, "admin alerts for the payment", 0, sendPushToAdmins.mock.calls.filter((c) => /needs a look/.test(c[0].body)).length);
    check(S, "legacy totals before the cutoff", base.legacy, after.legacy);
  });

  test("payment did not move the early delivery date or its warranty", async () => {
    const slots = await slotsForParent(db, "bulk", o.id);
    check(S, "delivery date of the handed-over unit after payment", handedOver.toISOString(), slots[0].deliveredAt!.toISOString());
    check(S, "its warranty end (14 days from the real date)", "2026-12-29T16:00:00.000Z", warrantyEndsAt(slots[0].deliveredAt)!.toISOString());
    check(S, "the other four delivered by the payment", 0, slots.slice(1).filter((x) => x.deliveredAt).length);
    check(S, "Mark this account delivered once paid", true, (await markAccountDelivered(db, { ref: { slotId: slotIds[1] }, at: new Date() })).ok);
    check(S, "held units once paid", 0, (await books()).supplierHeld);
  });
});

describe("3. wrong amount, wrong currency, wrong order", () => {
  const S = "3 wrong amount or order";
  test("a payment for a different amount never settles", async () => {
    const o = await make();
    const before = await books();
    sendPushToAdmins.mockClear();
    blitz.pay(o.blitzId, 144000);
    const r = await confirmWholesalePayment(db, o.id, deps);
    check(S, "result of the check", "review", r.kind);
    check(S, "payment status", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "review reason", "amount_mismatch", (await wholesaleDetail(db, o.id))!.reviewReason ?? "");
    for (let i = 0; i < 3; i++) await confirmWholesalePayment(db, o.id, deps);
    await sweepWholesaleOrders(db, deps);
    check(S, "review entries after repeated checks", 1, await events(o.id, "payment_review"));
    check(S, "paid entries", 0, await events(o.id, "paid"));
    check(S, "revenue change", 0, (await books()).revenue - before.revenue, true);
    check(S, "Accept payment on a wrong amount", false, (await acceptReviewedPayment(db, o.id, adminId, deps)).ok);
    check(S, "still in review after the refused accept", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "Mark this account delivered while in review", false, (await markAccountDelivered(db, { ref: { slotId: (await slotsForParent(db, "bulk", o.id))[0].id }, at: new Date() })).ok);
    check(S, "Close review without a note", false, (await closeReview(db, o.id, adminId, "")).ok);
    check(S, "Close review with a note", true, (await closeReview(db, o.id, adminId, "Refunded in Blitz")).ok);
    check(S, "payment status after closing", "cancelled", (await statusOf(o.id)) ?? "");
    await sweepWholesaleOrders(db, deps);
    check(S, "the closed payment is not raised again", 1, await events(o.id, "payment_review"));
  });

  test("a payment in another currency never settles", async () => {
    const o = await make();
    blitz.pay(o.blitzId, 145000, "EUR");
    await confirmWholesalePayment(db, o.id, deps);
    check(S, "status for the right number in the wrong currency", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "its review reason", "currency_mismatch", (await wholesaleDetail(db, o.id))!.reviewReason ?? "");
    await closeReview(db, o.id, adminId, "Refunded in Blitz");
  });

  test("a payment with no currency named is held for a person, never settled on its own", async () => {
    const o = await make();
    const before = await books();
    blitz.pay(o.blitzId, 145000, "");
    await confirmWholesalePayment(db, o.id, deps);
    check(S, "status for the exact total with no currency named", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "its review reason", "currency_missing", (await wholesaleDetail(db, o.id))!.reviewReason ?? "");
    check(S, "revenue change while held", 0, (await books()).revenue - before.revenue, true);
    check(S, "Accept payment on it", true, (await acceptReviewedPayment(db, o.id, adminId, deps)).ok);
    check(S, "revenue added once accepted", 145000, (await books()).revenue - before.revenue, true);
  });

  test("a payment on another order's checkout never settles this one", async () => {
    const x = await make();
    const y = await make();
    const before = await books();
    blitz.pay(y.blitzId);
    // The buyer of X comes back with Y's processor order id in the address.
    const res = await returnGET(new Request(`https://accshopp.test/pay/w/${x.token}/return?order=${y.blitzId}`), { params: Promise.resolve({ token: x.token }) });
    check(S, "return page answer", 303, res.status);
    check(S, "order X after returning with order Y's reference", "unpaid", (await statusOf(x.id)) ?? "");
    // A checkout that is not on file for any order is paid at the processor.
    blitz.orders.set("bo_stranger", { status: "PAID", amount: 145000, currency: "USD", key: "none", ref: x.orderCode });
    await sweepWholesaleOrders(db, deps);
    check(S, "order X after an unknown checkout was paid for the same amount", "unpaid", (await statusOf(x.id)) ?? "");
    check(S, "order Y, whose own checkout was paid", "paid", (await statusOf(y.id)) ?? "");
    check(S, "revenue added for the two orders together", 145000, (await books()).revenue - before.revenue, true);
    const steal = await db.insert(s.bulkPaymentAttempts).values({ bulkSaleId: x.id, blitzOrderId: y.blitzId, processor: "STRIPE", idempotencyKey: "k", checkoutUrl: "https://x" }).then(() => "bound", () => "refused");
    check(S, "binding one processor order to two bulk orders", "refused", steal);
    await cancelWholesaleOrder(db, x.id, adminId, deps);
  });
});

describe("4. webhook: signature, replay and retries", () => {
  const S = "4 webhook replay";
  test("only a fresh, correctly signed webhook leads to a check", async () => {
    const o = await make();
    blitz.pay(o.blitzId);
    const calls = () => blitz.statusCalls;
    let n = calls();
    const forged = await webhookPOST(signed("{}", { secret: "not-the-secret", deliveryId: "dlv-forged" }));
    check(S, "webhook signed with the wrong secret", 401, forged.status);
    const stale = await webhookPOST(signed("{}", { ts: Math.floor(Date.now() / 1000) - 3600, deliveryId: "dlv-stale" }));
    check(S, "captured webhook replayed an hour later", 401, stale.status);
    const bare = await webhookPOST(new Request("https://accshopp.test/api/blitz/webhook", { method: "POST", body: "{}" }));
    check(S, "webhook with no signature", 401, bare.status);
    check(S, "processor checks made for the rejected webhooks", 0, calls() - n);
    check(S, "order after the rejected webhooks", "unpaid", (await statusOf(o.id)) ?? "");

    const other = await webhookPOST(signed("{}", { event: "subscription.cancelled" }));
    check(S, "signed webhook of another kind", true, (await other.json()).ignored === "subscription.cancelled");
    check(S, "order after the unrelated webhook", "unpaid", (await statusOf(o.id)) ?? "");

    const before = await books();
    n = calls();
    const first = await webhookPOST(signed("{}", { deliveryId: "dlv-2" }));
    check(S, "valid webhook", 200, first.status);
    check(S, "order after the valid webhook", "paid", (await statusOf(o.id)) ?? "");
    for (let i = 0; i < 4; i++) await webhookPOST(signed("{}", { deliveryId: "dlv-2" }));
    await webhookPOST(signed("{}", { deliveryId: "dlv-3" }));
    check(S, "paid entries after five retries and a second delivery", 1, await events(o.id, "paid"));
    check(S, "revenue added by all of them together", 145000, (await books()).revenue - before.revenue, true);
    check(S, "deliveries written down", 2, Number((await db.select({ n: count() }).from(s.webhookEvents).where(sql`${s.webhookEvents.externalEventId} in ('blitz:dlv-2', 'blitz:dlv-3')`))[0].n));
  });
});

describe("5. expired links", () => {
  const S = "5 expired";
  test("a link stays open 48 hours unless the owner picks another length", async () => {
    at(0);
    const hours = async (id: string) => {
      const [l] = await db.select({ at: s.bulkPaymentLinks.expiresAt }).from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.bulkSaleId, id));
      return (l.at.getTime() - Date.now()) / 3600_000;
    };
    expect(await hours((await make({ expiresInDays: undefined })).id)).toBe(48);
    expect(await hours((await make({ expiresInDays: 14 })).id)).toBe(14 * 24);
  });
  test("an expired link cannot be paid into the books", async () => {
    at(0);
    const o = await make({ expiresInDays: 1 });
    const slotIds = (await slotsForParent(db, "bulk", o.id)).map((x) => x.id);
    const [held] = await stock(1);
    await assignStock(db, { ref: { slotId: slotIds[0] }, stockAccountId: held, actorUserId: adminId });
    const before = await books();
    at(2 * DAY);
    check(S, "link page status after its date", "expired", (await publicOrderByToken(db, o.token))!.status);
    const pay = await payPOST(new Request(`https://accshopp.test/pay/w/${o.token}/checkout`, { method: "POST" }), { params: Promise.resolve({ token: o.token }) });
    check(S, "Pay on an expired link goes to the processor", false, (pay.headers.get("location") ?? "").includes("blitz"));
    check(S, "opening a checkout on an expired link", "not_payable", ((await openWholesaleCheckout(db, o.token, deps)) as { reason: string }).reason);
    const sweep = await sweepWholesaleOrders(db, deps);
    check(S, "sweep moves it to expired", 1, sweep.expired);
    check(S, "payment status", "expired", (await statusOf(o.id)) ?? "");
    check(S, "held stock moved by expiry", 1, (await slotsForParent(db, "bulk", o.id)).filter((x) => x.stockAccountId).length);
    check(S, "new stock held for an expired order", false, (await assignStock(db, { ref: { slotId: slotIds[1] }, stockAccountId: (await stock(1))[0], actorUserId: adminId })).ok);

    // The buyer still had the processor page open and pays late.
    blitz.pay(o.blitzId);
    sendPushToAdmins.mockClear();
    const r = await checkWholesaleOrder(db, o.id, deps);
    check(S, "late exact payment", "review", r.kind);
    check(S, "payment status after the late payment", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "review reason", "paid_after_expiry", (await wholesaleDetail(db, o.id))!.reviewReason ?? "");
    check(S, "revenue change while in review", 0, (await books()).revenue - before.revenue, true);
    check(S, "Mark this account delivered while in review", false, (await markAccountDelivered(db, { ref: { slotId: slotIds[0] }, at: new Date() })).ok);

    // The admin decides to keep the money: checked again with the processor, then counted once.
    check(S, "Accept payment after review", true, (await acceptReviewedPayment(db, o.id, adminId, deps)).ok);
    check(S, "Accept payment a second time", false, (await acceptReviewedPayment(db, o.id, adminId, deps)).ok);
    await sweepWholesaleOrders(db, deps);
    check(S, "payment status after accepting", "paid", (await statusOf(o.id)) ?? "");
    check(S, "paid entries", 1, await events(o.id, "paid"));
    check(S, "revenue added, once", 145000, (await books()).revenue - before.revenue, true);
  });

  test("paid in the gap before the sweep noticed the date still goes to review", async () => {
    at(0);
    const o = await make({ expiresInDays: 1 });
    at(2 * DAY);
    blitz.pay(o.blitzId);
    const r = await confirmWholesalePayment(db, o.id, deps);
    check(S, "payment found on an unpaid order already past its date", "review", r.kind);
    check(S, "its status", "payment_review", (await statusOf(o.id)) ?? "");
    await closeReview(db, o.id, adminId, "Refunded in Blitz");
    at(0);
  });
});

describe("6. cancelled links", () => {
  const S = "6 cancelled";
  test("cancelling returns held stock, keeps delivered units and blocks payment", async () => {
    at(0);
    const o = await make();
    const slotIds = (await slotsForParent(db, "bulk", o.id)).map((x) => x.id);
    const ids = await stock(2);
    await assignStock(db, { ref: { slotId: slotIds[0] }, stockAccountId: ids[0], actorUserId: adminId });
    await assignStock(db, { ref: { slotId: slotIds[1] }, stockAccountId: ids[1], actorUserId: adminId });
    await recordPrepaidDelivery(db, { slotId: slotIds[0], at: new Date("2026-12-16T16:00:00Z"), reason: "Handed over before payment", confirmed: true, actorUserId: adminId });
    const before = await books();
    const ready = (await availableStockOptions(db)).length;

    const c = await cancelWholesaleOrder(db, o.id, adminId, deps);
    check(S, "Cancel link", true, c.ok);
    check(S, "payment status", "cancelled", (await statusOf(o.id)) ?? "");
    const slots = await slotsForParent(db, "bulk", o.id);
    check(S, "held, undelivered stock returned to available stock", 1, (await availableStockOptions(db)).length - ready);
    check(S, "the delivered unit stays on the order", true, slots[0].stockAccountId === ids[0] && Boolean(slots[0].deliveredAt));
    check(S, "Cancel a second time", false, (await cancelWholesaleOrder(db, o.id, adminId, deps)).ok);
    check(S, "new stock held for a cancelled order", false, (await assignStock(db, { ref: { slotId: slotIds[2] }, stockAccountId: ids[1], actorUserId: adminId })).ok);
    check(S, "link page status", "cancelled", (await publicOrderByToken(db, o.token))!.status);
    const created = blitz.n;
    const pay = await payPOST(new Request(`https://accshopp.test/pay/w/${o.token}/checkout`, { method: "POST" }), { params: Promise.resolve({ token: o.token }) });
    check(S, "Pay on a cancelled link goes to the processor", false, (pay.headers.get("location") ?? "").includes("blitz"));
    check(S, "checkouts opened by the cancelled link", 0, blitz.n - created);

    // Paid anyway on the processor page that was already open, after the stock went back.
    blitz.pay(o.blitzId);
    await sweepWholesaleOrders(db, deps);
    check(S, "status after a payment on the cancelled link", "payment_review", (await statusOf(o.id)) ?? "");
    check(S, "review reason", "paid_after_cancel", (await wholesaleDetail(db, o.id))!.reviewReason ?? "");
    check(S, "paid entries", 0, await events(o.id, "paid"));
    check(S, "revenue change", 0, (await books()).revenue - before.revenue, true);
    check(S, "stock pulled back onto the order by the payment", 1, (await slotsForParent(db, "bulk", o.id)).filter((x) => x.stockAccountId).length);
    await closeReview(db, o.id, adminId, "Refunded in Blitz");
    check(S, "status after closing the review", "cancelled", (await statusOf(o.id)) ?? "");
  });

  test("cancel and payment arriving together: one outcome, never both", async () => {
    const o = await make();
    const before = await books();
    blitz.pay(o.blitzId);
    const [c] = await Promise.all([cancelWholesaleOrder(db, o.id, adminId, deps), confirmWholesalePayment(db, o.id, deps)]);
    check(S, "Cancel on an order that was just paid", false, c.ok);
    check(S, "its status", "paid", (await statusOf(o.id)) ?? "");
    check(S, "cancelled entries", 0, await events(o.id, "cancelled"));
    check(S, "revenue added, once", 145000, (await books()).revenue - before.revenue, true);

    // The processor can't be reached when the admin cancels: the cancel goes
    // ahead, and the payment that was already there lands in review later.
    const p = await make();
    blitz.pay(p.blitzId);
    blitz.down = true;
    vi.spyOn(blitz, "status").mockImplementationOnce(() => {
      throw new Error("Blitz 503");
    });
    const c2 = await cancelWholesaleOrder(db, p.id, adminId, deps);
    blitz.down = false;
    check(S, "Cancel while the processor is unreachable", true, c2.ok);
    await sweepWholesaleOrders(db, deps);
    check(S, "the payment found afterwards", "payment_review", (await statusOf(p.id)) ?? "");
    check(S, "paid entries for it", 0, await events(p.id, "paid"));
    await closeReview(db, p.id, adminId, "Refunded in Blitz");
  });
});

describe("7. a second checkout for the same order", () => {
  const S = "7 second checkout";
  test("both checkouts stay on file and only one payment counts", async () => {
    const o = await make();
    const before = await books();
    // The processor refuses Stripe when the buyer presses Pay, so a PayPal checkout is opened.
    at(5 * 60_000);
    blitz.refuse.add("STRIPE");
    const pay = await payPOST(new Request(`https://accshopp.test/pay/w/${o.token}/checkout`, { method: "POST" }), { params: Promise.resolve({ token: o.token }) });
    blitz.refuse.clear();
    const d = (await wholesaleDetail(db, o.id))!;
    check(S, "Pay answer", 303, pay.status);
    check(S, "checkouts on file", 2, d.attempts.length);
    const second = d.attempts[1].blitzOrderId;
    check(S, "buyer sent to the checkout that is on file", `https://pay.blitz.test/c/${second}`, pay.headers.get("location") ?? "");
    const sent = blitz.bodies[blitz.bodies.length - 1];
    check(S, "fields sent to the processor", "amountMinorUnits,checkoutMode,currency,externalOrderRef,idempotencyKey,provider,returnUrl", Object.keys(sent).sort().join(","));
    check(S, "amount sent to the processor", "145000", String(sent.amountMinorUnits));
    check(S, "our order code sent as the reference", o.orderCode, String(sent.externalOrderRef));
    check(S, "checkout key cannot match a site order's", true, String(sent.idempotencyKey).startsWith("WS"));

    blitz.pay(second);
    await confirmWholesalePayment(db, o.id, deps);
    check(S, "paid on the second checkout", "paid", (await statusOf(o.id)) ?? "");
    // The first checkout is then paid as well.
    blitz.pay(o.blitzId);
    sendPushToAdmins.mockClear();
    await webhookPOST(signed("{}", { deliveryId: "dlv-dup" }));
    await sweepWholesaleOrders(db, deps);
    const after = (await wholesaleDetail(db, o.id))!;
    check(S, "status after a second payment", "paid", after.status);
    check(S, "flagged for a look", "duplicate_payment", after.reviewOpen ? (after.reviewReason ?? "") : "not flagged");
    check(S, "paid entries", 1, await events(o.id, "paid"));
    check(S, "revenue added, once", 145000, (await books()).revenue - before.revenue, true);
    check(S, "admin alerts for the second payment", 1, sendPushToAdmins.mock.calls.filter((c) => /needs a look/.test(c[0].body)).length);
    check(S, "alerts carry no link", false, sendPushToAdmins.mock.calls.some((c) => JSON.stringify(c).includes(o.token)));
    await closeReview(db, o.id, adminId, "Refunded the extra payment in Blitz");
    check(S, "status after closing the review", "paid", (await statusOf(o.id)) ?? "");
  });

  test("pressing Pay again returns the same checkout, and a down processor falls back to it", async () => {
    const o = await make();
    const a = await openWholesaleCheckout(db, o.token, deps);
    const b = await openWholesaleCheckout(db, o.token, deps);
    check(S, "Pay pressed twice opens one checkout", true, a.ok && b.ok && a.url === b.url);
    check(S, "checkouts on file after two presses", 1, (await wholesaleDetail(db, o.id))!.attempts.length);
    blitz.down = true;
    const c = await openWholesaleCheckout(db, o.token, deps);
    blitz.down = false;
    check(S, "Pay while the processor is unreachable uses the checkout on file", true, c.ok && a.ok && c.url === a.url);
    await cancelWholesaleOrder(db, o.id, adminId, deps);
  });
});

describe("8. a link stays payable, and Pay can't charge twice", () => {
  const S = "8 link stays payable";
  test("the card page died at the processor while our link is still open", async () => {
    at(0);
    const o = await make();
    const before = await books();
    blitz.orders.get(o.blitzId)!.status = "EXPIRED";
    at(60_000);
    const pay = await payPOST(new Request(`https://accshopp.test/pay/w/${o.token}/checkout`, { method: "POST" }), { params: Promise.resolve({ token: o.token }) });
    const d = (await wholesaleDetail(db, o.id))!;
    check(S, "checkouts on file after Pay on a dead card page", 2, d.attempts.length);
    const fresh = d.attempts[1].blitzOrderId;
    check(S, "buyer sent to the new card page", `https://pay.blitz.test/c/${fresh}`, pay.headers.get("location") ?? "");
    check(S, "new card page is for the same locked total", 145000, blitz.orders.get(fresh)!.amount, true);
    check(S, "its key still cannot match a site order's", true, blitz.orders.get(fresh)!.key.startsWith("WS") && blitz.orders.get(fresh)!.key.endsWith("n2"));
    blitz.pay(fresh);
    await webhookPOST(signed("{}", { deliveryId: "dlv-fresh" }));
    check(S, "paid on the new card page", "paid", (await statusOf(o.id)) ?? "");
    check(S, "revenue added, once", 145000, (await books()).revenue - before.revenue, true);
  });

  test("pressing Pay after the money already arrived opens nothing new", async () => {
    const o = await make();
    const before = await books();
    blitz.pay(o.blitzId);
    const created = blitz.n;
    const pay = await payPOST(new Request(`https://accshopp.test/pay/w/${o.token}/checkout`, { method: "POST" }), { params: Promise.resolve({ token: o.token }) });
    check(S, "Pay after paying goes to a card page", false, (pay.headers.get("location") ?? "").includes("blitz"));
    check(S, "new card pages opened", 0, blitz.n - created);
    check(S, "order settled by that press", "paid", (await statusOf(o.id)) ?? "");
    check(S, "revenue added, once", 145000, (await books()).revenue - before.revenue, true);
  });
});

describe("9. the Create payment link form", () => {
  const S = "9 create form";
  test("amounts typed by the admin are read exactly and checked by the server", async () => {
    const form = (over: Record<string, string>) => {
      const fd = new FormData();
      const v = { partnerId, productId, quantity: "5", unitPrice: "290.50", total: "1452.50", currency: "USD", buyerEmail: "", expiresInDays: "7", requestKey: `form-${++seq}-fixture`, ...over };
      for (const [k, val] of Object.entries(v)) fd.set(k, val);
      return fd;
    };
    const made = blitz.n;
    check(S, "total that does not match 5 at $290.50", false, (await createWholesaleLinkAction(form({ total: "1450.00" }))).ok);
    check(S, "unit price that is not a plain amount", false, (await createWholesaleLinkAction(form({ unitPrice: "29O" }))).ok);
    check(S, "unit price with three decimals", false, (await createWholesaleLinkAction(form({ unitPrice: "290.505" }))).ok);
    check(S, "quantity that is not a whole number", false, (await createWholesaleLinkAction(form({ quantity: "2.5" }))).ok);
    check(S, "currency changed in the request", false, (await createWholesaleLinkAction(form({ currency: "EUR" }))).ok);
    check(S, "card pages opened by the refused forms", 0, blitz.n - made);
    const r = await createWholesaleLinkAction(form({}));
    if (!r.ok) throw new Error(r.error);
    check(S, "link returned to the admin at once", true, /\/pay\/w\/[A-Za-z0-9_-]{43}$/.test(r.url));
    const d = (await wholesaleDetail(db, r.bulkSaleId))!;
    check(S, "unit price stored", 29050, d.unitPriceCents, true);
    check(S, "total stored", 145250, d.totalCents, true);
    check(S, "amount asked of the processor", 145250, blitz.orders.get(d.attempts[0].blitzOrderId)!.amount, true);
    await cancelWholesaleOrder(db, r.bulkSaleId, adminId, deps);
  });
});

describe("10. what did not change", () => {
  const S = "10 unchanged";
  test("legacy totals, hand-entered bulk orders and site orders", async () => {
    const end = await books();
    check(S, "legacy totals (orders before the cutoff)", base.legacy, end.legacy);
    check(S, "site orders", base.siteOrders, end.siteOrders);
    check(S, "site order rows", base.siteOrderRows, end.siteOrderRows);
    check(S, "site payment rows", base.paymentRows, end.paymentRows);
    check(S, "partner and affiliate commissions", 0, end.commissionRows + end.affiliateCommissionRows);
    const paid = Number((await db.select({ n: count() }).from(s.bulkSales).where(eq(s.bulkSales.paymentStatus, "paid")))[0].n);
    const [{ total }] = await db.select({ total: sql<number>`coalesce(sum(${s.bulkSales.revenueCents}), 0)` }).from(s.bulkSales).where(eq(s.bulkSales.paymentStatus, "paid"));
    check(S, "revenue added in total equals the paid link orders", Number(total), end.revenue - base.revenue, true);
    check(S, "bulk sales added in total equals paid link orders", paid, end.bulkOrders - base.bulkOrders);

    // A hand-entered bulk order still behaves as it always did.
    const [hand] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.coachName, "Hand Entered Coach"));
    const fd = new FormData();
    for (const [k, v] of Object.entries({ coachName: "Hand Entered Coach", accounts: "3", revenue: "700", profit: "0", soldOn: "2026-12-18" })) fd.set(k, v);
    check(S, "Edit on a hand-entered bulk order", true, (await updateBulkSale(hand.id, fd)).ok);
    check(S, "its revenue counts straight away, as before", 10000, (await books()).revenue - end.revenue, true);
    await setUpSlots(db, { kind: "bulk", parentId: hand.id, count: 3 });
    const [slot] = await slotsForParent(db, "bulk", hand.id);
    const [st] = await stock(1);
    await assignStock(db, { ref: { slotId: slot.id }, stockAccountId: st, actorUserId: adminId });
    check(S, "Mark this account delivered on a hand-entered bulk order", true, (await markAccountDelivered(db, { ref: { slotId: slot.id }, at: new Date() })).ok);
    check(S, "Remove on a hand-entered bulk order", true, (await deleteBulkSale(hand.id)).ok);
    check(S, "nothing was emailed in any scenario", 0, sendEmail.mock.calls.length);
  });
});
