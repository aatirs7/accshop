import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Nothing in these scenarios may send email or reach outside the process.
const sendEmail = vi.fn();
vi.mock("@/lib/email/resend", () => ({ sendEmail }));

import { formatDate, formatMoney } from "@/lib/format";
import { fulfilledDateToInstant, shopDateString } from "@/lib/orders/status";
import { REVIEW_CHECKS, approveStock, rejectStock, saveIntakeBatch, setReviewCheck, type ReviewCheck } from "@/lib/inventory/store";
import { assignStock, markAccountDelivered, recordReplacement, setUpSlots, slotsForParent, warrantyEndsAt } from "@/lib/inventory/slots";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  markOrdered,
  purchaseOrderSnapshot,
  recordPayment,
  recordReceipt,
  recordUnitOutcome,
  reversePayment,
  syncStatusForStock,
} from "@/lib/purchasing/store";
import { retailOrderFinance, slotOrderFinance, supplierFinance } from "@/lib/finance/reports";

/**
 * Point 5 of the purchasing and finance request, end to end, on an isolated
 * in-memory database with fictional suppliers, buyers and placeholder
 * accounts. No real record is read or changed, nothing is paid, and no
 * email or message is sent. Each check records expected vs actual in
 * `evidence`, saved when POINT5_OUT is set.
 */

let db: Database;
let adminId: string, buyerId: string, productId: string;
const evidence: { scenario: string; check: string; expected: string; actual: string }[] = [];
let seq = 0;

function check(scenario: string, label: string, expected: number | string | boolean, actual: number | string | boolean, money = true) {
  const fmt = (v: number | string | boolean) => (typeof v === "number" && money ? formatMoney(v) : String(v));
  evidence.push({ scenario, check: label, expected: fmt(expected), actual: fmt(actual) });
  expect(actual).toBe(expected);
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "scenario-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [b] = await db.insert(s.users).values({ email: "scenario-buyer@example.test" }).returning();
  buyerId = b.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "Account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
  // Set POINT5_OUT=<file> to save the expected-vs-actual table.
  if (process.env.POINT5_OUT) writeFileSync(process.env.POINT5_OUT, JSON.stringify(evidence, null, 1));
});

async function supplier(name: string) {
  const [sup] = await db.insert(s.suppliers).values({ name } as never).returning();
  return sup.id;
}

/** The supplier's own intake: real validation, encryption and duplicate checks. */
async function supplierSubmits(supplierId: string, qty: number) {
  const rows = Array.from({ length: qty }, () => {
    const k = ++seq;
    return { username: `fict${k}`, accountPassword: ["fixture", "pw", k].join("-"), contact: `fict${k}@mail.test`, codeMethod: "code_link", codeLink: `https://codes.test/${k}`, mailboxConfirmed: true };
  });
  const res = await saveIntakeBatch(db, { supplierId, productId, rows });
  return res.map((r) => {
    if (!r.ok) throw new Error(r.errors.join(", "));
    return r.id;
  });
}

async function approve(id: string) {
  for (const c of Object.keys(REVIEW_CHECKS) as ReviewCheck[]) await setReviewCheck(db, id, c, true);
  expect(await approveStock(db, id, adminId)).toBe(true);
  await syncStatusForStock(db, id, adminId);
}

async function newPo(supplierId: string, terms: "prepay" | "after_receipt" = "prepay") {
  const r = await createPurchaseOrder(db, { supplierId, units: 5, unitPriceCents: 21000, paymentTerms: terms, expectedOn: null, notes: "fictional", actorUserId: adminId });
  if (!r.ok) throw new Error(r.error);
  await markOrdered(db, r.id, adminId);
  return r.id;
}

const pay = (supplierId: string, poId: string | null, kind: "advance" | "payment" | "refund" | "credit", amountCents: number, extra: object = {}) =>
  recordPayment(db, { supplierId, purchaseOrderId: poId, kind, amountCents, method: "Zelle", reference: null, paidOn: "2026-12-10", note: null, actorUserId: adminId, ...extra });

const snap = async (id: string) => (await purchaseOrderSnapshot(db, id))!;

describe("1. five units at $210, $1,050 prepaid, accepted 2 then 3", () => {
  test("advance and received cost after each batch", async () => {
    const S = "1 prepay 2+3";
    const sup = await supplier("Fictional Supplier One");
    const po = await newPo(sup);
    expect((await pay(sup, po, "advance", 105000)).ok).toBe(true);
    const first = await supplierSubmits(sup, 2);
    await recordReceipt(db, { poId: po, stockAccountIds: first, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    for (const id of first) await approve(id);
    let f = await snap(po);
    check(S, "received cost after batch 1", 42000, f.figures.receivedValueCents);
    check(S, "advance remaining after batch 1", 63000, f.figures.advanceOutstandingCents);
    check(S, "status after batch 1", "partial", f.status);
    const second = await supplierSubmits(sup, 3);
    await recordReceipt(db, { poId: po, stockAccountIds: second, receivedOn: "2026-12-12", note: null, actorUserId: adminId });
    for (const id of second) await approve(id);
    f = await snap(po);
    check(S, "received cost after batch 2", 105000, f.figures.receivedValueCents);
    check(S, "advance remaining after batch 2", 0, f.figures.advanceOutstandingCents);
    check(S, "payable after batch 2", 0, f.figures.payableCents);
    check(S, "status after batch 2", "received", f.status);
    check(S, "cash paid (separate from cost)", 105000, f.figures.cashPaidCents);
  });
});

describe("2. rejection and replacement", () => {
  test("one unit rejected, supplier sends a replacement at no extra cost", async () => {
    const S = "2 rejection + replacement";
    const sup = await supplier("Fictional Supplier Two");
    const po = await newPo(sup);
    await pay(sup, po, "advance", 105000);
    const batch = await supplierSubmits(sup, 5);
    await recordReceipt(db, { poId: po, stockAccountIds: batch, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    for (const id of batch.slice(0, 4)) await approve(id);
    expect(await rejectStock(db, batch[4], adminId, "fails login")).toBe(true);
    await syncStatusForStock(db, batch[4], adminId);
    let f = await snap(po);
    check(S, "accepted / rejected", "4/1", `${f.counts.accepted}/${f.counts.rejected}`);
    check(S, "advance while 1 owed", 21000, f.figures.advanceOutstandingCents);
    await recordUnitOutcome(db, { poId: po, stockAccountId: batch[4], outcome: "replace", note: null, actorUserId: adminId });
    const again = await recordUnitOutcome(db, { poId: po, stockAccountId: batch[4], outcome: "credit", note: null, actorUserId: adminId });
    check(S, "second outcome for same unit ignored", true, again.ok && Boolean(again.already));
    const [rep] = await supplierSubmits(sup, 1);
    await recordReceipt(db, { poId: po, stockAccountIds: [rep], receivedOn: "2026-12-13", note: null, actorUserId: adminId });
    await approve(rep);
    f = await snap(po);
    check(S, "received cost after replacement", 105000, f.figures.receivedValueCents);
    check(S, "advance after replacement", 0, f.figures.advanceOutstandingCents);
    check(S, "cash paid unchanged", 105000, f.figures.cashPaidCents);
  });
});

describe("3. partial payment and payable", () => {
  test("pay after receipt: $500 paid against $1,050 received", async () => {
    const S = "3 partial payment";
    const sup = await supplier("Fictional Supplier Three");
    const po = await newPo(sup, "after_receipt");
    const batch = await supplierSubmits(sup, 5);
    await recordReceipt(db, { poId: po, stockAccountIds: batch, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    for (const id of batch) await approve(id);
    check(S, "payable before paying", 105000, (await snap(po)).figures.payableCents);
    await pay(sup, po, "payment", 50000, { reference: "P1" });
    check(S, "payable after $500", 55000, (await snap(po)).figures.payableCents);
    await pay(sup, po, "payment", 55000, { reference: "P2" });
    const f = await snap(po);
    check(S, "payable after $550 more", 0, f.figures.payableCents);
    check(S, "advance", 0, f.figures.advanceOutstandingCents);
  });
});

describe("4. duplicate submission and payment retry", () => {
  test("same accounts submitted twice, same delivery twice, same payment twice", async () => {
    const S = "4 duplicates";
    const sup = await supplier("Fictional Supplier Four");
    const po = await newPo(sup);
    const row = { username: "dupuser", accountPassword: ["fixture", "dup"].join("-"), contact: "dup@mail.test", codeMethod: "code_link", codeLink: "https://codes.test/dup", mailboxConfirmed: true };
    const firstIntake = await saveIntakeBatch(db, { supplierId: sup, productId, rows: [row] });
    const secondIntake = await saveIntakeBatch(db, { supplierId: sup, productId, rows: [row] });
    check(S, "duplicate account submission refused", "true/false", `${firstIntake[0].ok}/${secondIntake[0].ok}`);
    const ids = firstIntake.flatMap((r) => (r.ok ? [r.id] : []));
    const key = "scenario-receipt-0001";
    await recordReceipt(db, { poId: po, stockAccountIds: ids, receivedOn: "2026-12-11", note: null, actorUserId: adminId, idempotencyKey: key });
    const retry = await recordReceipt(db, { poId: po, stockAccountIds: ids, receivedOn: "2026-12-11", note: null, actorUserId: adminId, idempotencyKey: key });
    const resubmit = await recordReceipt(db, { poId: po, stockAccountIds: ids, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    check(S, "delivery retry saved once", true, retry.ok && Boolean(retry.already));
    check(S, "same accounts on a second delivery refused", false, resubmit.ok);
    check(S, "units submitted on the order", 1, (await snap(po)).counts.submitted, false);

    const pkey = "scenario-payment-0001";
    const p1 = await pay(sup, po, "advance", 105000, { idempotencyKey: pkey, reference: "TX-1" });
    const p2 = await pay(sup, po, "advance", 105000, { idempotencyKey: pkey, reference: "TX-1" });
    const p3 = await pay(sup, po, "advance", 105000, { reference: "TX-1" });
    check(S, "payment retry saved once", true, p1.ok && p2.ok && Boolean(p2.already));
    check(S, "look-alike payment needs confirming", false, p3.ok);
    check(S, "cash paid", 105000, (await snap(po)).figures.cashPaidCents);
    // A wrong entry is corrected by reversal, never deleted.
    const wrong = await pay(sup, po, "payment", 9900, { reference: "typo" });
    if (wrong.ok) await reversePayment(db, wrong.id, "typed by mistake", adminId);
    const rows = await db.select().from(s.supplierPayments).where(eq(s.supplierPayments.purchaseOrderId, po));
    check(S, "ledger rows kept (orig, wrong, reversal)", 3, rows.length, false);
    check(S, "cash paid after reversal", 105000, (await snap(po)).figures.cashPaidCents);
  });
});

describe("5. cancelled order, refund, credit", () => {
  test("purchase order cancelled after 2 of 5; refund recorded; a credit settles a payable", async () => {
    const S = "5 cancel/refund/credit";
    const sup = await supplier("Fictional Supplier Five");
    const po = await newPo(sup);
    await pay(sup, po, "advance", 105000);
    const batch = await supplierSubmits(sup, 2);
    await recordReceipt(db, { poId: po, stockAccountIds: batch, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    for (const id of batch) await approve(id);
    const c = await cancelPurchaseOrder(db, po, "supplier out of stock", adminId);
    check(S, "units cancelled", 3, c.ok ? c.unitsCancelled : -1, false);
    let f = await snap(po);
    check(S, "paid but not received, to reconcile", 63000, f.figures.advanceOutstandingCents);
    await pay(sup, po, "refund", 63000);
    f = await snap(po);
    check(S, "after refund recorded", 0, f.figures.advanceOutstandingCents);
    check(S, "net cash paid", 42000, f.figures.cashPaidCents - f.figures.refundsCents);

    const po2 = await newPo(sup, "after_receipt");
    const b2 = await supplierSubmits(sup, 1);
    await recordReceipt(db, { poId: po2, stockAccountIds: b2, receivedOn: "2026-12-11", note: null, actorUserId: adminId });
    await approve(b2[0]);
    await pay(sup, po2, "credit", 21000);
    f = await snap(po2);
    check(S, "credit note settles payable without cash", 0, f.figures.payableCents);
    check(S, "cash paid on credit-settled order", 0, f.figures.cashPaidCents);

    // A refunded site order: deducted from contribution, nothing rewritten.
    const [o] = await db
      .insert(s.orders)
      .values({ orderCode: "SCNREF", userId: buyerId, productId, quantity: 1, unitPriceCents: 50000, totalCents: 50000, paymentMethod: "zelle", paymentStatus: "refunded", paidAt: new Date() } as never)
      .returning();
    await db.insert(s.deliverables).values({ orderId: o.id, supplierId: sup, costCents: 21000 });
    const r = (await retailOrderFinance(db, [o.id])).get(o.id)!;
    check(S, "refunded order gross margin (unchanged)", 29000, r.profit.grossMarginCents);
    check(S, "refunded order contribution", -21000, r.profit.netContributionCents);
  });
});

async function sell(kind: "retail" | "manual" | "bulk", sup: string) {
  const ids: string[] = [];
  for (const id of await supplierSubmits(sup, 6)) {
    await approve(id);
    ids.push(id);
  }
  await db.update(s.stockAccounts).set({ unitCostCents: 21000 }).where(eq(s.stockAccounts.supplierId, sup));
  if (kind === "retail") {
    const [o] = await db
      .insert(s.orders)
      .values({ orderCode: `SCN${++seq}`, userId: buyerId, productId, quantity: 5, unitPriceCents: 50000, totalCents: 250000, paymentMethod: "zelle", paymentStatus: "paid", paidAt: new Date() } as never)
      .returning();
    const ds = await db.insert(s.deliverables).values(Array.from({ length: 5 }, () => ({ orderId: o.id }))).returning();
    for (let i = 0; i < 5; i++) await assignStock(db, { ref: { deliverableId: ds[i].id }, stockAccountId: ids[i], actorUserId: adminId });
    return { refs: ds.map((d) => ({ deliverableId: d.id })), spare: ids[5], profit: async () => (await retailOrderFinance(db, [o.id])).get(o.id)!.profit };
  }
  const parentId =
    kind === "bulk"
      ? (await db.insert(s.bulkSales).values({ coachName: "Fictional coach", accounts: 5, revenueCents: 250000, profitCents: 77700, soldAt: new Date() }).returning())[0].id
      : (await db.insert(s.manualOrders).values({ customerName: "Fictional buyer", amountCents: 250000, profitCents: 77700, soldAt: new Date() }).returning())[0].id;
  await setUpSlots(db, { kind, parentId, count: 5 });
  const slots = await slotsForParent(db, kind, parentId);
  for (let i = 0; i < 5; i++) await assignStock(db, { ref: { slotId: slots[i].id }, stockAccountId: ids[i], actorUserId: adminId });
  return {
    refs: slots.map((x) => ({ slotId: x.id })),
    spare: ids[5],
    profit: async () => (await slotOrderFinance(db, kind, [{ id: parentId, revenueCents: 250000, accounts: kind === "bulk" ? 5 : null }])).get(parentId)!,
  };
}

describe("6. site, manual and bulk sale: five units at $500", () => {
  for (const kind of ["retail", "manual", "bulk"] as const) {
    test(`${kind}: $2,500 revenue, $1,050 COGS, $1,450 margin, one $210 replacement gives $1,240 once`, async () => {
      const S = `6 sale (${kind === "retail" ? "site" : kind})`;
      const sup = await supplier(`Fictional ${kind} supplier`);
      const sale = await sell(kind, sup);
      let p = await sale.profit();
      check(S, "revenue", 250000, p.revenueCents);
      check(S, "stock COGS", 105000, p.cogsCents);
      check(S, "gross margin before fees", 145000, p.grossMarginCents);
      check(S, "reconciled (no estimates)", true, p.reconciled);
      await markAccountDelivered(db, { ref: sale.refs[0], at: new Date("2026-12-18T15:00:00Z") });
      expect((await recordReplacement(db, { original: sale.refs[0], stockAccountId: sale.spare, actorUserId: adminId })).ok).toBe(true);
      const [extra] = await supplierSubmits(sup, 1);
      await approve(extra);
      await db.update(s.stockAccounts).set({ unitCostCents: 21000 }).where(eq(s.stockAccounts.id, extra));
      const twice = await recordReplacement(db, { original: sale.refs[0], stockAccountId: extra, actorUserId: adminId });
      check(S, "second replacement of same account refused", false, twice.ok);
      p = await sale.profit();
      check(S, "replacement cost", 21000, p.replacementCostCents);
      check(S, "COGS unchanged by replacement", 105000, p.cogsCents);
      check(S, "net contribution before fees", 124000, p.netContributionCents);
    });
  }

  test("supplier view: cash paid is not added on top of COGS", async () => {
    const S = "6 no double count";
    const sup = await supplier("Fictional paid supplier");
    const po = await newPo(sup);
    await pay(sup, po, "advance", 105000);
    const sale = await sell("bulk", sup);
    void sale;
    const f = (await supplierFinance(db)).find((x) => x.supplierId === sup)!;
    check(S, "cash paid (ledger)", 105000, f.cashPaidCents);
    check(S, "stock COGS on orders", 105000, f.assignedCostCents);
  });
});

describe("7. zero-cost supplier-funded replacement", () => {
  test("no duplicate cost, historical records unchanged", async () => {
    const S = "7 zero-cost replacement";
    const sup = await supplier("Fictional generous supplier");
    const sale = await sell("bulk", sup);
    await markAccountDelivered(db, { ref: sale.refs[1], at: new Date("2026-12-18T15:00:00Z") });
    const snapshotBefore = JSON.stringify(await db.select().from(s.bulkSales));
    const [free] = await supplierSubmits(sup, 1);
    await approve(free);
    await db.update(s.stockAccounts).set({ unitCostCents: 0 }).where(eq(s.stockAccounts.id, free));
    expect((await recordReplacement(db, { original: sale.refs[1], stockAccountId: free, actorUserId: adminId })).ok).toBe(true);
    const p = await sale.profit();
    check(S, "replacement cost", 0, p.replacementCostCents);
    check(S, "COGS", 105000, p.cogsCents);
    check(S, "net contribution", 145000, p.netContributionCents);
    const charges = (await db.select().from(s.replacements)).filter((r) => r.stockAccountId === free);
    check(S, "replacement ledger rows for it", 1, charges.length, false);
    check(S, "bulk orders table unchanged (typed profit kept)", true, JSON.stringify(await db.select().from(s.bulkSales)) === snapshotBefore);
  });
});

describe("8. dates on New York time", () => {
  test("evening UTC rollover, DST and no-op re-save", async () => {
    const S = "8 dates";
    const evening = new Date("2026-12-17T02:30:00Z");
    check(S, "9:30pm NY Dec 16 shows", "Dec 16, 2026", formatDate(evening));
    check(S, "warranty end shows", "Dec 30, 2026", formatDate(warrantyEndsAt(evening)!));
    check(S, "DST spring-forward night", "Mar 8, 2026", formatDate(new Date("2026-03-09T03:30:00Z")));
    check(S, "DST fall-back night", "Nov 1, 2026", formatDate(new Date("2026-11-02T04:30:00Z")));
    const [b] = await db.insert(s.bulkSales).values({ coachName: "Date coach", accounts: 1, revenueCents: 50000, profitCents: 0, soldAt: new Date() }).returning();
    await setUpSlots(db, { kind: "bulk", parentId: b.id, count: 1 });
    const [slot] = await slotsForParent(db, "bulk", b.id);
    await markAccountDelivered(db, { ref: { slotId: slot.id }, at: evening });
    await markAccountDelivered(db, { ref: { slotId: slot.id }, at: fulfilledDateToInstant(shopDateString(evening), new Date("2026-12-20T15:00:00Z"))! });
    const [after] = await slotsForParent(db, "bulk", b.id);
    check(S, "unchanged re-save keeps exact time", evening.toISOString(), after.deliveredAt!.toISOString());
  });
});
