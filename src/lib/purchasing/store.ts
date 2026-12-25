import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  purchaseOrderEvents,
  purchaseOrders,
  purchaseReceipts,
  purchaseUnitOutcomes,
  stockAccounts,
  supplierPayments,
  suppliers,
} from "@/lib/db/schema";
import { shopToday } from "@/lib/orders/status";
import {
  PAYMENT_KINDS,
  UNIT_OUTCOMES,
  derivedStatus,
  emptyOutcomes,
  ledgerTotals,
  poFigures,
  type OutcomeCounts,
  type PaymentKind,
  type PoFigures,
  type PoStatus,
  type UnitCounts,
  type UnitOutcome,
} from "@/lib/purchasing/math";

/**
 * Purchasing records. Every function takes the database so the rules can be
 * tested on PGlite. Nothing here sends money, contacts a bank or messages a
 * supplier, and the supplier's own page never reads these tables.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
/**
 * A database, or a transaction already open. Inside one, a function here runs
 * as a savepoint and is saved or dropped with it.
 */
export type Db = Database | Tx;
/** Set when an entry came through the owner's assistant connection. It is kept in the order's history. */
export type Via = "connector";

export type Result<T = object> = ({ ok: true; already?: boolean } & T) | { ok: false; error: string };

class Refusal extends Error {}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

async function refusable<R>(work: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, error: err.message };
    if (isUniqueViolation(err)) return { ok: false, error: "That was already saved. Refresh to see it." };
    throw err;
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDay(day: string | null | undefined, allowFuture: boolean): boolean {
  if (!day || !DAY_RE.test(day)) return false;
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) return false;
  return allowFuture || day <= shopToday();
}

async function event(tx: Db, poId: string, action: string, actorUserId: string | null, detail: Record<string, unknown> = {}, via?: Via) {
  await tx.insert(purchaseOrderEvents).values({ purchaseOrderId: poId, action, actorUserId, detail: via ? { ...detail, via } : detail });
}

// ---------------------------------------------------------------- orders

export type NewPurchaseOrder = {
  supplierId: string;
  units: number;
  unitPriceCents: number;
  paymentTerms: "prepay" | "after_receipt";
  expectedOn: string | null;
  notes: string | null;
  isTest?: boolean;
  actorUserId: string | null;
  idempotencyKey?: string | null;
  via?: Via;
};

function checkTerms(input: { units: number; unitPriceCents: number; paymentTerms: string; expectedOn: string | null }) {
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > 10_000) throw new Refusal("Units must be a whole number from 1 to 10,000.");
  if (!Number.isInteger(input.unitPriceCents) || input.unitPriceCents < 0 || input.unitPriceCents > 10_000_000) throw new Refusal("Enter the agreed price per unit.");
  if (input.paymentTerms !== "prepay" && input.paymentTerms !== "after_receipt") throw new Refusal("Pick prepay or pay after receipt.");
  if (input.expectedOn && !validDay(input.expectedOn, true)) throw new Refusal("Expected date isn't a valid date.");
}

export async function createPurchaseOrder(db: Db, input: NewPurchaseOrder): Promise<Result<{ id: string; reference: string }>> {
  if (input.idempotencyKey) {
    const [prior] = await db
      .select({ id: purchaseOrders.id, reference: purchaseOrders.reference })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.idempotencyKey, input.idempotencyKey));
    if (prior) return { ok: true, already: true, ...prior };
  }
  return refusable(async () => {
    checkTerms(input);
    const [sup] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId));
    if (!sup) throw new Refusal("Pick a supplier.");
    for (let attempt = 0; attempt < 5; attempt++) {
      const [{ n }] = await db.select({ n: count() }).from(purchaseOrders);
      const reference = `PO-${String(Number(n) + 1 + attempt).padStart(4, "0")}`;
      try {
        return await db.transaction(async (tx) => {
          const [po] = await tx
            .insert(purchaseOrders)
            .values({
              reference,
              supplierId: input.supplierId,
              units: input.units,
              unitPriceCents: input.unitPriceCents,
              paymentTerms: input.paymentTerms,
              expectedOn: input.expectedOn,
              notes: input.notes,
              isTest: input.isTest ?? false,
              createdBy: input.actorUserId,
              idempotencyKey: input.idempotencyKey ?? null,
            })
            .returning({ id: purchaseOrders.id, reference: purchaseOrders.reference });
          await event(tx, po.id, "created", input.actorUserId, {
            units: input.units,
            unitPriceCents: input.unitPriceCents,
            paymentTerms: input.paymentTerms,
            expectedOn: input.expectedOn,
          }, input.via);
          return { ok: true as const, ...po };
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (input.idempotencyKey) {
          const [prior] = await db
            .select({ id: purchaseOrders.id, reference: purchaseOrders.reference })
            .from(purchaseOrders)
            .where(eq(purchaseOrders.idempotencyKey, input.idempotencyKey));
          if (prior) return { ok: true, already: true, ...prior };
        }
      }
    }
    throw new Refusal("Couldn't number the purchase order. Try again.");
  });
}

/** Quantity, price, terms, date and notes; quantity and price only while draft. */
export async function editPurchaseOrder(
  db: Database,
  poId: string,
  patch: { units: number; unitPriceCents: number; paymentTerms: "prepay" | "after_receipt"; expectedOn: string | null; notes: string | null },
  actorUserId: string | null,
): Promise<Result> {
  return refusable(async () => {
    checkTerms(patch);
    return db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId)).for("update");
      if (!po) throw new Refusal("Purchase order not found.");
      if (po.status === "cancelled") throw new Refusal("A cancelled purchase order can't change.");
      if (po.status !== "draft" && (patch.units !== po.units || patch.unitPriceCents !== po.unitPriceCents)) {
        throw new Refusal("Units and price are fixed once ordered. Cancel the rest and raise a new order instead.");
      }
      const before = { units: po.units, unitPriceCents: po.unitPriceCents, paymentTerms: po.paymentTerms, expectedOn: po.expectedOn, notes: po.notes };
      const changed = Object.fromEntries(
        Object.entries(patch).filter(([k, v]) => before[k as keyof typeof before] !== v),
      );
      if (Object.keys(changed).length === 0) return { ok: true as const, already: true };
      await tx.update(purchaseOrders).set(patch).where(eq(purchaseOrders.id, poId));
      await event(tx, poId, "edited", actorUserId, {
        before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]])),
        after: changed,
      });
      return { ok: true as const };
    });
  });
}

export async function markOrdered(db: Db, poId: string, actorUserId: string | null, via?: Via): Promise<Result> {
  return refusable(() =>
    db.transaction(async (tx) => {
      const [po] = await tx
        .update(purchaseOrders)
        .set({ status: "ordered", orderedAt: new Date() })
        .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.status, "draft")))
        .returning({ id: purchaseOrders.id });
      if (!po) throw new Refusal("Only a draft can be marked ordered.");
      await event(tx, poId, "status_changed", actorUserId, { from: "draft", to: "ordered" }, via);
      return { ok: true as const };
    }),
  );
}

/**
 * Cancels whatever is still owed. Units already accepted stay received and
 * owed for; pending units stay in review. The units cancelled and the money
 * position at that moment go into the history, so the remaining amount is
 * reconciled explicitly (refund or keep as supplier credit).
 */
export async function cancelPurchaseOrder(db: Db, poId: string, reason: string, actorUserId: string | null, via?: Via): Promise<Result<{ unitsCancelled: number }>> {
  return refusable(() =>
    db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId)).for("update");
      if (!po) throw new Refusal("Purchase order not found.");
      if (po.status === "cancelled") return { ok: true as const, already: true, unitsCancelled: po.unitsCancelled };
      const snap = await poSnapshot(tx, po);
      const unitsCancelled = snap.figures.unitsOwed;
      await tx
        .update(purchaseOrders)
        .set({ status: "cancelled", unitsCancelled, cancelledAt: new Date(), cancelReason: reason })
        .where(eq(purchaseOrders.id, poId));
      const after = poFigures({ ...po, unitsCancelled, counts: snap.counts, outcomes: snap.outcomes, ledger: snap.ledger });
      await event(tx, poId, "cancelled", actorUserId, {
        from: snap.status,
        reason,
        unitsCancelled,
        receivedValueCents: after.receivedValueCents,
        settledCents: after.settledCents,
        advanceOutstandingCents: after.advanceOutstandingCents,
        payableCents: after.payableCents,
      }, via);
      return { ok: true as const, unitsCancelled };
    }),
  );
}

// ---------------------------------------------------------------- deliveries

/**
 * Records a delivery against an ordered purchase order and links the
 * supplier's submitted stock accounts to it. Only that supplier's accounts,
 * only ones not linked anywhere yet, and never more than the order still
 * expects. Linking never approves anything: each account is still reviewed
 * on Inventory. An account with no cost yet takes the agreed unit price.
 */
export async function recordReceipt(
  db: Db,
  input: { poId: string; stockAccountIds: string[]; receivedOn: string; note: string | null; actorUserId: string | null; idempotencyKey?: string | null; via?: Via },
): Promise<Result<{ receiptId: string; linked: number }>> {
  if (input.idempotencyKey) {
    const [prior] = await db.select({ id: purchaseReceipts.id }).from(purchaseReceipts).where(eq(purchaseReceipts.idempotencyKey, input.idempotencyKey));
    if (prior) return { ok: true, already: true, receiptId: prior.id, linked: 0 };
  }
  const ids = [...new Set(input.stockAccountIds)].filter(Boolean);
  return refusable(async () => {
    if (ids.length === 0) throw new Refusal("Pick the accounts that arrived.");
    if (!validDay(input.receivedOn, false)) throw new Refusal("Pick the day they arrived (not in the future).");
    return db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.poId)).for("update");
      if (!po) throw new Refusal("Purchase order not found.");
      if (po.status === "draft") throw new Refusal("Mark the order as ordered first.");
      if (po.status === "cancelled") throw new Refusal("This order is cancelled.");
      const snap = await poSnapshot(tx, po);
      const room = snap.figures.unitsOwed;
      if (ids.length > room) {
        throw new Refusal(room === 0 ? "Nothing more is owed on this order." : `Only ${room} more ${room === 1 ? "unit is" : "units are"} owed on this order.`);
      }
      const [receipt] = await tx
        .insert(purchaseReceipts)
        .values({ purchaseOrderId: po.id, receivedOn: input.receivedOn, note: input.note, createdBy: input.actorUserId, idempotencyKey: input.idempotencyKey ?? null })
        .returning({ id: purchaseReceipts.id });
      const linked = await tx
        .update(stockAccounts)
        .set({ purchaseReceiptId: receipt.id })
        .where(and(inArray(stockAccounts.id, ids), eq(stockAccounts.supplierId, po.supplierId), isNull(stockAccounts.purchaseReceiptId)))
        .returning({ id: stockAccounts.id });
      if (linked.length !== ids.length) {
        throw new Refusal("Some of those accounts are from another supplier or already on a delivery. Refresh and pick again.");
      }
      await tx
        .update(stockAccounts)
        .set({ unitCostCents: po.unitPriceCents })
        .where(and(inArray(stockAccounts.id, ids), isNull(stockAccounts.unitCostCents), eq(stockAccounts.used, false)));
      await event(tx, po.id, "receipt_recorded", input.actorUserId, { receiptId: receipt.id, units: ids.length, receivedOn: input.receivedOn }, input.via);
      await syncStatus(tx, po.id, input.actorUserId, input.via);
      return { ok: true as const, receiptId: receipt.id, linked: ids.length };
    });
  });
}

/** One outcome per rejected unit on this order. */
export async function recordUnitOutcome(
  db: Db,
  input: { poId: string; stockAccountId: string; outcome: UnitOutcome; note: string | null; actorUserId: string | null; via?: Via },
): Promise<Result> {
  return refusable(async () => {
    if (!UNIT_OUTCOMES.includes(input.outcome)) throw new Refusal("Pick what happens to this unit.");
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select({ status: stockAccounts.reviewStatus, poId: purchaseReceipts.purchaseOrderId })
        .from(stockAccounts)
        .innerJoin(purchaseReceipts, eq(purchaseReceipts.id, stockAccounts.purchaseReceiptId))
        .where(eq(stockAccounts.id, input.stockAccountId));
      if (!row || row.poId !== input.poId) throw new Refusal("That account isn't on this order.");
      if (row.status !== "rejected") throw new Refusal("Only a rejected unit gets an outcome.");
      const [existing] = await tx.select({ id: purchaseUnitOutcomes.id }).from(purchaseUnitOutcomes).where(eq(purchaseUnitOutcomes.stockAccountId, input.stockAccountId));
      if (existing) return { ok: true as const, already: true };
      await tx.insert(purchaseUnitOutcomes).values({ purchaseOrderId: input.poId, stockAccountId: input.stockAccountId, outcome: input.outcome, note: input.note, createdBy: input.actorUserId });
      await event(tx, input.poId, "unit_outcome", input.actorUserId, { stockAccountId: input.stockAccountId, outcome: input.outcome }, input.via);
      await syncStatus(tx, input.poId, input.actorUserId, input.via);
      return { ok: true as const };
    });
  });
}

/**
 * Brings the stored status in line with what has arrived and been reviewed,
 * writing a history row when it changes. Called after deliveries, outcomes
 * and Inventory approvals or rejections.
 */
export async function syncStatus(tx: Db, poId: string, actorUserId: string | null, via?: Via) {
  const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  if (!po || po.status === "draft" || po.status === "cancelled") return;
  const snap = await poSnapshot(tx, po);
  if (snap.status !== po.status) {
    await tx.update(purchaseOrders).set({ status: snap.status }).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.status, po.status)));
    await event(tx, poId, "status_changed", actorUserId, { from: po.status, to: snap.status }, via);
  }
}

/** After an Inventory approve or reject: update the order the account arrived on, if any. */
export async function syncStatusForStock(db: Db, stockAccountId: string, actorUserId: string | null, via?: Via) {
  const [row] = await db
    .select({ poId: purchaseReceipts.purchaseOrderId })
    .from(stockAccounts)
    .innerJoin(purchaseReceipts, eq(purchaseReceipts.id, stockAccounts.purchaseReceiptId))
    .where(eq(stockAccounts.id, stockAccountId));
  if (row) await db.transaction((tx) => syncStatus(tx, row.poId, actorUserId, via));
}

// ---------------------------------------------------------------- payments

export type NewPayment = {
  supplierId: string;
  purchaseOrderId: string | null;
  kind: PaymentKind;
  amountCents: number;
  method: string | null;
  reference: string | null;
  paidOn: string;
  note: string | null;
  /** The owner confirmed this is a separate payment that only looks like one already recorded. */
  confirmedNotDuplicate?: boolean;
  actorUserId: string | null;
  idempotencyKey?: string | null;
  via?: Via;
};

export type PaymentResult = Result<{ id: string }> | { ok: false; error: string; duplicateOf: string };

/** An entry already on file that this one matches, or null. Corrected entries and reversals don't count. */
export async function findTwinPayment(db: Db, input: Pick<NewPayment, "supplierId" | "kind" | "amountCents" | "paidOn" | "reference">): Promise<{ id: string } | null> {
  const reference = input.reference?.trim() || null;
  const twins = await db
    .select({ id: supplierPayments.id, reference: supplierPayments.reference })
    .from(supplierPayments)
    .where(
      and(
        eq(supplierPayments.supplierId, input.supplierId),
        eq(supplierPayments.kind, input.kind),
        eq(supplierPayments.amountCents, input.amountCents),
        eq(supplierPayments.paidOn, input.paidOn),
        isNull(supplierPayments.reversesId),
        sql`not exists (select 1 from ${supplierPayments} r where r.reverses_id = ${supplierPayments.id})`,
      ),
    );
  return twins.find((t) => !reference || !t.reference || t.reference.trim() === reference) ?? null;
}

/**
 * Records money that already moved, by hand. Refuses a retry of the same
 * submission (same key) and, unless confirmed, anything matching an entry
 * already on file (same supplier, kind, amount and day, and the same
 * reference when both have one). Never edits or deletes an entry.
 */
export async function recordPayment(db: Db, input: NewPayment): Promise<PaymentResult> {
  if (input.idempotencyKey) {
    const [prior] = await db.select({ id: supplierPayments.id }).from(supplierPayments).where(eq(supplierPayments.idempotencyKey, input.idempotencyKey));
    if (prior) return { ok: true, already: true, id: prior.id };
  }
  try {
    if (!PAYMENT_KINDS.includes(input.kind)) throw new Refusal("Pick what kind of entry this is.");
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Refusal("Enter an amount in dollars.");
    if (!validDay(input.paidOn, false)) throw new Refusal("Pick the day the money moved (not in the future).");
    const [sup] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId));
    if (!sup) throw new Refusal("Pick a supplier.");
    let isTest = false;
    if (input.purchaseOrderId) {
      const [po] = await db
        .select({ supplierId: purchaseOrders.supplierId, isTest: purchaseOrders.isTest })
        .from(purchaseOrders)
        .where(eq(purchaseOrders.id, input.purchaseOrderId));
      if (!po || po.supplierId !== input.supplierId) throw new Refusal("That purchase order belongs to another supplier.");
      isTest = po.isTest;
    }
    if (!input.confirmedNotDuplicate) {
      const twin = await findTwinPayment(db, input);
      if (twin) {
        return {
          ok: false,
          duplicateOf: twin.id,
          error: "This matches an entry already recorded (same supplier, kind, amount and day). If it really is a second payment, tick \"This is a separate payment\" and save again.",
        };
      }
    }
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(supplierPayments)
        .values({
          supplierId: input.supplierId,
          purchaseOrderId: input.purchaseOrderId,
          kind: input.kind,
          amountCents: input.amountCents,
          currency: "USD",
          method: input.method,
          reference: input.reference?.trim() || null,
          paidOn: input.paidOn,
          note: input.note,
          isTest,
          createdBy: input.actorUserId,
          idempotencyKey: input.idempotencyKey ?? null,
        })
        .returning({ id: supplierPayments.id });
      if (input.purchaseOrderId) {
        await event(tx, input.purchaseOrderId, "payment_recorded", input.actorUserId, { paymentId: row.id, kind: input.kind, amountCents: input.amountCents, paidOn: input.paidOn }, input.via);
      }
      return { ok: true as const, id: row.id };
    });
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, error: err.message };
    if (isUniqueViolation(err) && input.idempotencyKey) {
      const [prior] = await db.select({ id: supplierPayments.id }).from(supplierPayments).where(eq(supplierPayments.idempotencyKey, input.idempotencyKey));
      if (prior) return { ok: true, already: true, id: prior.id };
    }
    throw err;
  }
}

/**
 * Corrects a mistaken entry without deleting it: adds a reversal row with
 * the opposite amount, linked to the original. One reversal per entry; the
 * right figure, if any, is then entered as a new entry.
 */
export async function reversePayment(db: Db, paymentId: string, reason: string, actorUserId: string | null, via?: Via): Promise<Result<{ id: string }>> {
  return refusable(() =>
    db.transaction(async (tx) => {
      const [orig] = await tx.select().from(supplierPayments).where(eq(supplierPayments.id, paymentId));
      if (!orig) throw new Refusal("Entry not found.");
      if (orig.reversesId) throw new Refusal("A correction can't itself be reversed. Record a new entry instead.");
      const [done] = await tx.select({ id: supplierPayments.id }).from(supplierPayments).where(eq(supplierPayments.reversesId, paymentId));
      if (done) return { ok: true as const, already: true, id: done.id };
      const [row] = await tx
        .insert(supplierPayments)
        .values({
          supplierId: orig.supplierId,
          purchaseOrderId: orig.purchaseOrderId,
          kind: orig.kind,
          amountCents: -orig.amountCents,
          currency: orig.currency,
          method: orig.method,
          reference: orig.reference,
          paidOn: shopToday(),
          note: `Correction: ${reason}`,
          reversesId: orig.id,
          isTest: orig.isTest,
          createdBy: actorUserId,
        })
        .returning({ id: supplierPayments.id });
      if (orig.purchaseOrderId) {
        await event(tx, orig.purchaseOrderId, "payment_reversed", actorUserId, { paymentId: orig.id, reversalId: row.id, amountCents: orig.amountCents, reason }, via);
      }
      return { ok: true as const, id: row.id };
    }),
  );
}

// ---------------------------------------------------------------- reading

type PoRow = typeof purchaseOrders.$inferSelect;
/** The columns the figures need, so a reader can leave notes and keys out of its query. */
export type PoCore = Pick<PoRow, "id" | "units" | "unitPriceCents" | "unitsCancelled" | "status">;

export async function unitCounts(tx: Db, poIds: string[]): Promise<Map<string, UnitCounts>> {
  const out = new Map<string, UnitCounts>();
  if (poIds.length === 0) return out;
  const rows = await tx
    .select({ poId: purchaseReceipts.purchaseOrderId, status: stockAccounts.reviewStatus, n: count() })
    .from(stockAccounts)
    .innerJoin(purchaseReceipts, eq(purchaseReceipts.id, stockAccounts.purchaseReceiptId))
    .where(inArray(purchaseReceipts.purchaseOrderId, poIds))
    .groupBy(purchaseReceipts.purchaseOrderId, stockAccounts.reviewStatus);
  for (const r of rows) {
    const c = out.get(r.poId) ?? { submitted: 0, pending: 0, accepted: 0, rejected: 0 };
    const n = Number(r.n);
    c.submitted += n;
    if (r.status === "approved") c.accepted += n;
    else if (r.status === "rejected") c.rejected += n;
    else c.pending += n;
    out.set(r.poId, c);
  }
  return out;
}

async function outcomeCounts(tx: Db, poIds: string[]): Promise<Map<string, OutcomeCounts>> {
  const out = new Map<string, OutcomeCounts>();
  if (poIds.length === 0) return out;
  // Only outcomes on units still rejected count (an outcome can't outlive its unit's state).
  const rows = await tx
    .select({ poId: purchaseUnitOutcomes.purchaseOrderId, outcome: purchaseUnitOutcomes.outcome, n: count() })
    .from(purchaseUnitOutcomes)
    .innerJoin(stockAccounts, eq(stockAccounts.id, purchaseUnitOutcomes.stockAccountId))
    .where(and(inArray(purchaseUnitOutcomes.purchaseOrderId, poIds), eq(stockAccounts.reviewStatus, "rejected")))
    .groupBy(purchaseUnitOutcomes.purchaseOrderId, purchaseUnitOutcomes.outcome);
  for (const r of rows) {
    const c = out.get(r.poId) ?? emptyOutcomes();
    if ((UNIT_OUTCOMES as readonly string[]).includes(r.outcome)) c[r.outcome as UnitOutcome] += Number(r.n);
    out.set(r.poId, c);
  }
  return out;
}

async function ledgerByPo(tx: Db, poIds: string[]) {
  const out = new Map<string, { kind: string; amountCents: number }[]>();
  if (poIds.length === 0) return out;
  const rows = await tx
    .select({ poId: supplierPayments.purchaseOrderId, kind: supplierPayments.kind, amountCents: supplierPayments.amountCents })
    .from(supplierPayments)
    .where(inArray(supplierPayments.purchaseOrderId, poIds));
  for (const r of rows) {
    if (!r.poId) continue;
    const list = out.get(r.poId) ?? [];
    list.push(r);
    out.set(r.poId, list);
  }
  return out;
}

export type PoSnapshot<P extends PoCore = PoRow> = { po: P; counts: UnitCounts; outcomes: OutcomeCounts; ledger: ReturnType<typeof ledgerTotals>; figures: PoFigures; status: PoStatus };

async function poSnapshot(tx: Db, po: PoRow): Promise<PoSnapshot> {
  return (await snapshots(tx, [po]))[0];
}

export async function snapshots<P extends PoCore>(tx: Db, pos: P[]): Promise<PoSnapshot<P>[]> {
  const ids = pos.map((p) => p.id);
  const [counts, outcomes, ledgers] = await Promise.all([unitCounts(tx, ids), outcomeCounts(tx, ids), ledgerByPo(tx, ids)]);
  return pos.map((po) => {
    const c = counts.get(po.id) ?? { submitted: 0, pending: 0, accepted: 0, rejected: 0 };
    const o = outcomes.get(po.id) ?? emptyOutcomes();
    const l = ledgerTotals(ledgers.get(po.id) ?? []);
    const figures = poFigures({ units: po.units, unitPriceCents: po.unitPriceCents, unitsCancelled: po.unitsCancelled, counts: c, outcomes: o, ledger: l });
    // A cancelled order expects nothing more, even if a pending unit is rejected later.
    if (po.status === "cancelled") figures.unitsOwed = 0;
    return { po, counts: c, outcomes: o, ledger: l, figures, status: derivedStatus(po.status, c, figures) };
  });
}

export async function purchaseOrderSnapshot(db: Database, poId: string): Promise<PoSnapshot | null> {
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  return po ? poSnapshot(db, po) : null;
}

export async function listPurchaseOrders(db: Database, opts: { supplierId?: string; limit?: number } = {}) {
  const pos = await db
    .select()
    .from(purchaseOrders)
    .where(opts.supplierId ? eq(purchaseOrders.supplierId, opts.supplierId) : undefined)
    .orderBy(desc(purchaseOrders.createdAt))
    .limit(opts.limit ?? 200);
  return snapshots(db, pos);
}

/**
 * Money position with each supplier: every purchase order plus ledger
 * entries not tied to one. Test entries are left out.
 */
export async function supplierBalances(db: Db) {
  const pos = await db.select().from(purchaseOrders).where(eq(purchaseOrders.isTest, false));
  const snaps = await snapshots(db, pos);
  const loose = await db
    .select({ supplierId: supplierPayments.supplierId, kind: supplierPayments.kind, amountCents: supplierPayments.amountCents })
    .from(supplierPayments)
    .where(and(isNull(supplierPayments.purchaseOrderId), eq(supplierPayments.isTest, false)));
  const by = new Map<string, { received: number; ledger: { kind: string; amountCents: number }[]; unitsOwed: number; openOrders: number }>();
  const get = (id: string) => {
    let v = by.get(id);
    if (!v) by.set(id, (v = { received: 0, ledger: [], unitsOwed: 0, openOrders: 0 }));
    return v;
  };
  const ledgerRows = await db
    .select({ poId: supplierPayments.purchaseOrderId, kind: supplierPayments.kind, amountCents: supplierPayments.amountCents })
    .from(supplierPayments)
    .where(eq(supplierPayments.isTest, false));
  const poSupplier = new Map(pos.map((p) => [p.id, p.supplierId]));
  for (const r of ledgerRows) {
    if (r.poId && poSupplier.has(r.poId)) get(poSupplier.get(r.poId)!).ledger.push(r);
  }
  for (const r of loose) get(r.supplierId).ledger.push(r);
  for (const s of snaps) {
    const v = get(s.po.supplierId);
    v.received += s.figures.receivedValueCents;
    if (s.status !== "cancelled" && s.status !== "draft") {
      v.unitsOwed += s.figures.unitsOwed;
      if (s.status !== "received") v.openOrders += 1;
    }
  }
  const out = new Map<string, { receivedValueCents: number; cashPaidCents: number; refundsCents: number; creditsCents: number; advanceOutstandingCents: number; payableCents: number; unitsOwed: number; openOrders: number }>();
  for (const [id, v] of by) {
    const l = ledgerTotals(v.ledger);
    const settled = l.cashOut - l.cashIn + l.credits;
    out.set(id, {
      receivedValueCents: v.received,
      cashPaidCents: l.cashOut,
      refundsCents: l.cashIn,
      creditsCents: l.credits,
      advanceOutstandingCents: Math.max(0, settled - v.received),
      payableCents: Math.max(0, v.received - settled),
      unitsOwed: v.unitsOwed,
      openOrders: v.openOrders,
    });
  }
  return out;
}

export async function poEvents(db: Database, poId: string) {
  return db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.purchaseOrderId, poId)).orderBy(asc(purchaseOrderEvents.createdAt));
}

export async function poReceipts(db: Database, poId: string) {
  const receipts = await db.select().from(purchaseReceipts).where(eq(purchaseReceipts.purchaseOrderId, poId)).orderBy(asc(purchaseReceipts.createdAt));
  const units = receipts.length
    ? await db
        .select({
          id: stockAccounts.id,
          receiptId: stockAccounts.purchaseReceiptId,
          hint: stockAccounts.fingerprint,
          reviewStatus: stockAccounts.reviewStatus,
          used: stockAccounts.used,
          outcome: purchaseUnitOutcomes.outcome,
        })
        .from(stockAccounts)
        .leftJoin(purchaseUnitOutcomes, eq(purchaseUnitOutcomes.stockAccountId, stockAccounts.id))
        .where(inArray(stockAccounts.purchaseReceiptId, receipts.map((r) => r.id)))
        .orderBy(asc(stockAccounts.createdAt))
    : [];
  return receipts.map((r) => ({ ...r, units: units.filter((u) => u.receiptId === r.id) }));
}

/** The supplier's submitted accounts not yet on any delivery, newest batch first. */
/** Accounts that came from a supplier and stand on no delivery, per supplier. Used ones count: they arrived all the same. */
export async function unlinkedCounts(db: Database): Promise<Map<string, number>> {
  const rows = await db
    .select({ supplierId: stockAccounts.supplierId, n: count() })
    .from(stockAccounts)
    .where(and(isNull(stockAccounts.purchaseReceiptId), inArray(stockAccounts.reviewStatus, ["pending", "approved"])))
    .groupBy(stockAccounts.supplierId);
  return new Map(rows.map((r) => [r.supplierId, Number(r.n)]));
}

export async function unlinkedStock(db: Database, supplierId: string, limit = 200) {
  return db
    .select({ id: stockAccounts.id, hint: stockAccounts.fingerprint, batchId: stockAccounts.batchId, reviewStatus: stockAccounts.reviewStatus, createdAt: stockAccounts.createdAt })
    .from(stockAccounts)
    .where(and(eq(stockAccounts.supplierId, supplierId), isNull(stockAccounts.purchaseReceiptId), ne(stockAccounts.reviewStatus, "legacy_unverified")))
    .orderBy(desc(stockAccounts.createdAt))
    .limit(limit);
}

export async function paymentsFor(db: Database, where: { supplierId?: string; purchaseOrderId?: string }, limit = 200) {
  const conds = [
    where.supplierId ? eq(supplierPayments.supplierId, where.supplierId) : undefined,
    where.purchaseOrderId ? eq(supplierPayments.purchaseOrderId, where.purchaseOrderId) : undefined,
  ].filter(Boolean);
  const rows = await db
    .select({ p: supplierPayments, supplierName: suppliers.name, poReference: purchaseOrders.reference })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, supplierPayments.purchaseOrderId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(supplierPayments.paidOn), desc(supplierPayments.createdAt))
    .limit(limit);
  const reversed = new Set(rows.map((r) => r.p.reversesId).filter(Boolean));
  return rows.map((r) => ({ ...r.p, supplierName: r.supplierName, poReference: r.poReference, reversed: reversed.has(r.p.id) }));
}
