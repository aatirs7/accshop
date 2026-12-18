import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { REVIEW_CHECKS, approveStock, rejectStock, setReviewCheck, type ReviewCheck } from "@/lib/inventory/store";
import { dollarsToCents, poFigures, emptyOutcomes, ledgerTotals } from "@/lib/purchasing/math";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  editPurchaseOrder,
  markOrdered,
  poEvents,
  purchaseOrderSnapshot,
  recordPayment,
  recordReceipt,
  recordUnitOutcome,
  reversePayment,
  supplierBalances,
  syncStatusForStock,
} from "@/lib/purchasing/store";

// Fictional suppliers and placeholder bytes only. No real record, payment
// or message is involved; nothing here can reach a bank or a supplier.
let db: Database;
let adminId: string, productId: string;
const blob = Buffer.from("synthetic");
let n = 0;

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [u] = await db.insert(s.users).values({ email: "buyer@example.test", role: "admin" }).returning();
  adminId = u.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
}, 60000);

async function supplier(name = "Fictional supplier") {
  const [sup] = await db.insert(s.suppliers).values({ name } as never).returning();
  return sup.id;
}

/** A supplier batch submitted on their link: pending review. */
async function submit(supplierId: string, qty: number) {
  const batchId = `batch-${++n}`;
  const rows = await db
    .insert(s.stockAccounts)
    .values(Array.from({ length: qty }, () => ({ supplierId, productId, ciphertext: blob, iv: blob, authTag: blob, reviewStatus: "pending" as const, batchId })))
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}

/** The normal Inventory review: four checks then approve, or reject. */
async function approve(id: string) {
  for (const c of Object.keys(REVIEW_CHECKS) as ReviewCheck[]) await setReviewCheck(db, id, c, true);
  expect(await approveStock(db, id, adminId)).toBe(true);
  await syncStatusForStock(db, id, adminId);
}
async function reject(id: string) {
  expect(await rejectStock(db, id, adminId, "fails login check")).toBe(true);
  await syncStatusForStock(db, id, adminId);
}

const today = new Date().toISOString().slice(0, 10);
const day = "2026-12-01";

async function po(supplierId: string, units = 5, price = 21000, terms: "prepay" | "after_receipt" = "prepay") {
  const r = await createPurchaseOrder(db, { supplierId, units, unitPriceCents: price, paymentTerms: terms, expectedOn: null, notes: null, actorUserId: adminId });
  if (!r.ok) throw new Error(r.error);
  expect((await markOrdered(db, r.id, adminId)).ok).toBe(true);
  return r.id;
}

async function pay(supplierId: string, poId: string | null, kind: "advance" | "payment" | "refund" | "credit", cents: number, extra: Partial<Parameters<typeof recordPayment>[1]> = {}) {
  return recordPayment(db, { supplierId, purchaseOrderId: poId, kind, amountCents: cents, method: "Zelle", reference: null, paidOn: day, note: null, actorUserId: adminId, ...extra });
}

const fig = async (poId: string) => (await purchaseOrderSnapshot(db, poId))!;

describe("five units at $210 with a $1,050 prepayment", () => {
  test("2 accepted then 3: $420 received and $630 advance, then $1,050 and $0", async () => {
    const sup = await supplier();
    const id = await po(sup);
    expect((await pay(sup, id, "advance", 105000)).ok).toBe(true);

    const first = await submit(sup, 2);
    expect((await recordReceipt(db, { poId: id, stockAccountIds: first, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(true);
    let f = await fig(id);
    // Arrived but not reviewed: nothing is owed for them yet.
    expect(f.counts).toEqual({ submitted: 2, pending: 2, accepted: 0, rejected: 0 });
    expect(f.figures.receivedValueCents).toBe(0);
    expect(f.figures.advanceOutstandingCents).toBe(105000);
    for (const x of first) await approve(x);
    f = await fig(id);
    expect(f.figures.receivedValueCents).toBe(42000);
    expect(f.figures.advanceOutstandingCents).toBe(63000);
    expect(f.figures.payableCents).toBe(0);
    expect(f.figures.unitsOwed).toBe(3);
    expect(f.status).toBe("partial");

    const second = await submit(sup, 3);
    expect((await recordReceipt(db, { poId: id, stockAccountIds: second, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(true);
    for (const x of second) await approve(x);
    f = await fig(id);
    expect(f.figures.receivedValueCents).toBe(105000);
    expect(f.figures.advanceOutstandingCents).toBe(0);
    expect(f.figures.payableCents).toBe(0);
    expect(f.figures.unitsOwed).toBe(0);
    expect(f.status).toBe("received");
    expect(f.po.status).toBe("received");
    // Agreed price flows onto the stock so assigned cost (COGS) is $210 each.
    const stock = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.supplierId, sup));
    expect(stock.every((x) => x.unitCostCents === 21000)).toBe(true);
    // Cash paid stays $1,050: separate from what was received.
    expect(f.figures.cashPaidCents).toBe(105000);
    const actions = (await poEvents(db, id)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["created", "status_changed", "receipt_recorded", "payment_recorded"]));
  });
});

describe("rejection and replacement", () => {
  test("supplier-funded replacement: rejected unit replaced at no extra cost, nothing counted twice", async () => {
    const sup = await supplier();
    const id = await po(sup);
    await pay(sup, id, "advance", 105000);
    const batch = await submit(sup, 5);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch.slice(0, 4)) await approve(x);
    await reject(batch[4]);
    let f = await fig(id);
    expect(f.counts).toEqual({ submitted: 5, pending: 0, accepted: 4, rejected: 1 });
    expect(f.figures.unitsOwed).toBe(1);
    expect(f.figures.rejectedAwaitingOutcome).toBe(1);
    expect(f.figures.advanceOutstandingCents).toBe(21000);
    expect((await recordUnitOutcome(db, { poId: id, stockAccountId: batch[4], outcome: "replace", note: null, actorUserId: adminId })).ok).toBe(true);
    // Saving it twice does nothing more.
    expect(await recordUnitOutcome(db, { poId: id, stockAccountId: batch[4], outcome: "credit", note: null, actorUserId: adminId })).toEqual({ ok: true, already: true });
    const [rep] = await submit(sup, 1);
    await recordReceipt(db, { poId: id, stockAccountIds: [rep], receivedOn: day, note: null, actorUserId: adminId });
    await approve(rep);
    f = await fig(id);
    expect(f.counts.accepted).toBe(5);
    expect(f.figures.receivedValueCents).toBe(105000);
    expect(f.figures.advanceOutstandingCents).toBe(0);
    expect(f.figures.cashPaidCents).toBe(105000);
    expect(f.status).toBe("received");
  });

  test("not replaced, kept as credit: unit no longer owed, the $210 stays with the supplier as unused advance", async () => {
    const sup = await supplier();
    const id = await po(sup);
    await pay(sup, id, "advance", 105000);
    const batch = await submit(sup, 5);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch.slice(0, 4)) await approve(x);
    await reject(batch[4]);
    await recordUnitOutcome(db, { poId: id, stockAccountId: batch[4], outcome: "credit", note: null, actorUserId: adminId });
    const f = await fig(id);
    expect(f.figures.unitsOwed).toBe(0);
    expect(f.figures.unitsExpected).toBe(4);
    expect(f.figures.receivedValueCents).toBe(84000);
    expect(f.figures.advanceOutstandingCents).toBe(21000);
    expect(f.status).toBe("received");
  });

  test("not replaced, refunded: the refund is counted once, from the ledger", async () => {
    const sup = await supplier();
    const id = await po(sup);
    await pay(sup, id, "advance", 105000);
    const batch = await submit(sup, 5);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch.slice(0, 4)) await approve(x);
    await reject(batch[4]);
    await recordUnitOutcome(db, { poId: id, stockAccountId: batch[4], outcome: "refund", note: null, actorUserId: adminId });
    expect((await fig(id)).figures.advanceOutstandingCents).toBe(21000);
    await pay(sup, id, "refund", 21000);
    const f = await fig(id);
    expect(f.figures.advanceOutstandingCents).toBe(0);
    expect(f.figures.payableCents).toBe(0);
    expect(f.figures.cashPaidCents - f.figures.refundsCents).toBe(84000);
  });
});

describe("pay after receipt, partial payments", () => {
  test("payable grows with accepted units and shrinks with payments", async () => {
    const sup = await supplier();
    const id = await po(sup, 5, 21000, "after_receipt");
    const batch = await submit(sup, 5);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch.slice(0, 3)) await approve(x);
    let f = await fig(id);
    expect(f.figures.payableCents).toBe(63000);
    await pay(sup, id, "payment", 50000);
    f = await fig(id);
    expect(f.figures.payableCents).toBe(13000);
    for (const x of batch.slice(3)) await approve(x);
    f = await fig(id);
    expect(f.figures.payableCents).toBe(55000);
    await pay(sup, id, "payment", 55000, { reference: "second" });
    f = await fig(id);
    expect(f.figures.payableCents).toBe(0);
    expect(f.figures.advanceOutstandingCents).toBe(0);
  });
});

describe("duplicates and retries", () => {
  test("a delivery submitted twice links once; other suppliers' and over-quota accounts are refused", async () => {
    const sup = await supplier();
    const other = await supplier("Other fictional supplier");
    const id = await po(sup, 3);
    const batch = await submit(sup, 2);
    const key = "receipt-key-0001";
    const a = await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId, idempotencyKey: key });
    const b = await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId, idempotencyKey: key });
    expect(a.ok && b.ok && b.already).toBe(true);
    // Same accounts again without the key: already on a delivery.
    expect((await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(false);
    const theirs = await submit(other, 1);
    expect((await recordReceipt(db, { poId: id, stockAccountIds: theirs, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(false);
    const tooMany = await submit(sup, 2);
    expect((await recordReceipt(db, { poId: id, stockAccountIds: tooMany, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(false);
    expect((await fig(id)).counts.submitted).toBe(2);
    const receipts = await db.select().from(s.purchaseReceipts).where(eq(s.purchaseReceipts.purchaseOrderId, id));
    expect(receipts).toHaveLength(1);
  });

  test("payment retry is saved once; a look-alike needs confirming; reversals keep history", async () => {
    const sup = await supplier();
    const id = await po(sup);
    const key = "payment-key-0001";
    const first = await pay(sup, id, "advance", 105000, { idempotencyKey: key, reference: "TX1" });
    const retry = await pay(sup, id, "advance", 105000, { idempotencyKey: key, reference: "TX1" });
    expect(first.ok && retry.ok && retry.already).toBe(true);
    const lookalike = await pay(sup, id, "advance", 105000, { reference: "TX1" });
    expect(lookalike.ok).toBe(false);
    expect(lookalike.ok === false && "duplicateOf" in lookalike).toBe(true);
    let rows = await db.select().from(s.supplierPayments).where(eq(s.supplierPayments.purchaseOrderId, id));
    expect(rows).toHaveLength(1);
    // Different reference: a separate transfer, still asks; confirmed, it saves.
    const confirmed = await pay(sup, id, "advance", 105000, { reference: "TX1", confirmedNotDuplicate: true });
    expect(confirmed.ok).toBe(true);
    expect((await fig(id)).figures.cashPaidCents).toBe(210000);
    // That second one was a mistake: reverse it. Twice is still once.
    if (!confirmed.ok) return;
    const r1 = await reversePayment(db, confirmed.id, "entered twice by mistake", adminId);
    const r2 = await reversePayment(db, confirmed.id, "again", adminId);
    expect(r1.ok && r2.ok && r2.already).toBe(true);
    rows = await db.select().from(s.supplierPayments).where(eq(s.supplierPayments.purchaseOrderId, id));
    expect(rows).toHaveLength(3); // original, mistaken entry, reversal: nothing deleted
    expect((await fig(id)).figures.cashPaidCents).toBe(105000);
    // A reversal can't itself be reversed.
    if (!r1.ok) return;
    expect((await reversePayment(db, r1.id, "undo", adminId)).ok).toBe(false);
  });

  test("a payment can't be tied to another supplier's purchase order", async () => {
    const a = await supplier();
    const b = await supplier("Second fictional supplier");
    const id = await po(a);
    expect((await pay(b, id, "payment", 1000)).ok).toBe(false);
  });
});

describe("cancellation", () => {
  test("cancel after 2 of 5: 3 units cancelled, $630 to reconcile, then a refund closes it", async () => {
    const sup = await supplier();
    const id = await po(sup);
    await pay(sup, id, "advance", 105000);
    const batch = await submit(sup, 2);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch) await approve(x);
    const c = await cancelPurchaseOrder(db, id, "supplier ran out", adminId);
    expect(c.ok && c.unitsCancelled).toBe(3);
    let f = await fig(id);
    expect(f.status).toBe("cancelled");
    expect(f.figures.unitsOwed).toBe(0);
    expect(f.figures.receivedValueCents).toBe(42000);
    expect(f.figures.advanceOutstandingCents).toBe(63000);
    const ev = (await poEvents(db, id)).find((e) => e.action === "cancelled")!;
    expect(ev.detail).toMatchObject({ unitsCancelled: 3, advanceOutstandingCents: 63000 });
    // No more deliveries on a cancelled order.
    const late = await submit(sup, 1);
    expect((await recordReceipt(db, { poId: id, stockAccountIds: late, receivedOn: day, note: null, actorUserId: adminId })).ok).toBe(false);
    await pay(sup, id, "refund", 63000);
    f = await fig(id);
    expect(f.figures.advanceOutstandingCents).toBe(0);
    expect(f.figures.payableCents).toBe(0);
  });

  test("a supplier credit note settles a payable without cash", async () => {
    const sup = await supplier();
    const id = await po(sup, 2, 21000, "after_receipt");
    const batch = await submit(sup, 2);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch) await approve(x);
    await pay(sup, id, "payment", 21000);
    await pay(sup, id, "credit", 21000);
    const f = await fig(id);
    expect(f.figures.payableCents).toBe(0);
    expect(f.figures.cashPaidCents).toBe(21000);
    expect(f.figures.creditsCents).toBe(21000);
  });
});

describe("rules", () => {
  test("units and price are fixed once ordered; edits are in the history", async () => {
    const sup = await supplier();
    const r = await createPurchaseOrder(db, { supplierId: sup, units: 5, unitPriceCents: 21000, paymentTerms: "prepay", expectedOn: null, notes: null, actorUserId: adminId });
    if (!r.ok) throw new Error(r.error);
    expect((await editPurchaseOrder(db, r.id, { units: 6, unitPriceCents: 20000, paymentTerms: "prepay", expectedOn: today, notes: "x" }, adminId)).ok).toBe(true);
    await markOrdered(db, r.id, adminId);
    expect((await editPurchaseOrder(db, r.id, { units: 7, unitPriceCents: 20000, paymentTerms: "prepay", expectedOn: today, notes: "x" }, adminId)).ok).toBe(false);
    const ev = await poEvents(db, r.id);
    expect(ev.map((e) => e.action)).toEqual(["created", "edited", "status_changed"]);
    expect(ev[1].detail).toMatchObject({ before: { units: 5, unitPriceCents: 21000 }, after: { units: 6, unitPriceCents: 20000 } });
  });

  test("purchase order create retry is saved once", async () => {
    const sup = await supplier();
    const input = { supplierId: sup, units: 1, unitPriceCents: 100, paymentTerms: "prepay" as const, expectedOn: null, notes: null, actorUserId: adminId, idempotencyKey: "po-key-00001" };
    const a = await createPurchaseOrder(db, input);
    const b = await createPurchaseOrder(db, input);
    expect(a.ok && b.ok && a.id === b.id && b.already).toBe(true);
  });

  test("supplier balance nets every order and loose entries; test orders are left out", async () => {
    const sup = await supplier("Balance supplier");
    const id = await po(sup, 2);
    const batch = await submit(sup, 2);
    await recordReceipt(db, { poId: id, stockAccountIds: batch, receivedOn: day, note: null, actorUserId: adminId });
    for (const x of batch) await approve(x);
    await pay(sup, null, "payment", 10000);
    const t = await createPurchaseOrder(db, { supplierId: sup, units: 1, unitPriceCents: 99900, paymentTerms: "prepay", expectedOn: null, notes: null, isTest: true, actorUserId: adminId });
    if (t.ok) await pay(sup, t.id, "advance", 99900);
    const b = (await supplierBalances(db)).get(sup)!;
    expect(b.receivedValueCents).toBe(42000);
    expect(b.cashPaidCents).toBe(10000);
    expect(b.payableCents).toBe(32000);
  });

  test("money parsing and pure figures", () => {
    expect(dollarsToCents("1,050")).toBe(105000);
    expect(dollarsToCents("$210.5")).toBe(21050);
    expect(dollarsToCents("-5")).toBeNull();
    expect(dollarsToCents("abc")).toBeNull();
    const f = poFigures({
      units: 5,
      unitPriceCents: 21000,
      unitsCancelled: 0,
      counts: { submitted: 2, pending: 0, accepted: 2, rejected: 0 },
      outcomes: emptyOutcomes(),
      ledger: ledgerTotals([{ kind: "advance", amountCents: 105000 }]),
    });
    expect([f.receivedValueCents, f.advanceOutstandingCents, f.unitsOwed, f.remainingToPayCents]).toEqual([42000, 63000, 3, 0]);
  });
});
