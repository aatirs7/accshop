import { and, asc, count, eq, inArray, isNull, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@/lib/db";
import { purchaseOrders, stockAccounts, supplierPayments, suppliers } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { shopToday } from "@/lib/orders/status";
import { STATUS_LABEL, type PaymentKind } from "@/lib/purchasing/math";
import { createPurchaseOrder, findTwinPayment, recordPayment, recordReceipt, reversePayment, snapshots, supplierBalances, type Db } from "@/lib/purchasing/store";
import { ConnectorError, must, plural, type Kind, type Run, type Saved } from "./kit";
import { canonical, hash } from "./rules";

/**
 * The four purchasing entries. The shop's own purchasing functions do all the
 * work; nothing here adds up money by itself.
 */

export type PurchasingEntry =
  | { action: "purchase_order"; supplierId: string; units: number; unitPriceCents: number; paymentTerms: "prepay" | "after_receipt"; expectedOn: string | null; notes: string | null }
  | { action: "delivery"; purchaseOrderId: string; stockAccountIds: string[]; receivedOn: string; note: string | null }
  | {
      action: "payment";
      supplierId: string;
      kind: Extract<PaymentKind, "advance" | "payment">;
      totalCents: number;
      lines: { purchaseOrderId: string | null; amountCents: number }[];
      paidOn: string;
      method: string | null;
      reference: string | null;
      note: string | null;
      confirmedNotDuplicate: boolean;
    }
  | { action: "reversal"; paymentId: string; reason: string };

export const MOVES_NO_MONEY = "This records a payment you already made. It moves no money.";
const MAX_LINES = 5;

// ---------------------------------------------------------------- the records an entry touches

export type Subject = { supplierId: string; supplierName: string; orderIds: string[] };

async function subjectOf(tx: Db, e: PurchasingEntry): Promise<Subject> {
  let supplierId = "";
  let orderIds: string[] = [];
  if (e.action === "purchase_order" || e.action === "payment") {
    supplierId = e.supplierId;
    if (e.action === "payment") orderIds = e.lines.flatMap((l) => l.purchaseOrderId ?? []);
  } else if (e.action === "delivery") {
    const [po] = await tx.select({ supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(eq(purchaseOrders.id, e.purchaseOrderId));
    if (!po) throw new ConnectorError("Purchase order not found. Use list_purchase_orders to get its id.");
    supplierId = po.supplierId;
    orderIds = [e.purchaseOrderId];
  } else {
    const [p] = await tx.select({ supplierId: supplierPayments.supplierId, poId: supplierPayments.purchaseOrderId }).from(supplierPayments).where(eq(supplierPayments.id, e.paymentId));
    if (!p) throw new ConnectorError("Payment not found. Use list_payments to get its id.");
    supplierId = p.supplierId;
    orderIds = p.poId ? [p.poId] : [];
  }
  return { ...(await lockSupplier(tx, supplierId)), orderIds };
}

/** These two locks hold off every other new order, delivery or payment for this supplier until the end: each of those points at one of these rows. */
export async function lockSupplier(tx: Db, supplierId: string): Promise<Omit<Subject, "orderIds">> {
  const [sup] = await tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId)).for("update");
  if (!sup) throw new ConnectorError("Supplier not found. Use list_suppliers to get its id.");
  await tx.select({ id: purchaseOrders.id }).from(purchaseOrders).where(eq(purchaseOrders.supplierId, supplierId)).orderBy(asc(purchaseOrders.id)).for("update");
  return { supplierId, supplierName: sup.name };
}

export const poColumns = {
  id: purchaseOrders.id,
  reference: purchaseOrders.reference,
  units: purchaseOrders.units,
  unitPriceCents: purchaseOrders.unitPriceCents,
  unitsCancelled: purchaseOrders.unitsCancelled,
  status: purchaseOrders.status,
  isTest: purchaseOrders.isTest,
};
export const orderSnaps = async (tx: Db, supplierId: string) =>
  snapshots(tx, await tx.select(poColumns).from(purchaseOrders).where(eq(purchaseOrders.supplierId, supplierId)).orderBy(asc(purchaseOrders.id)));

/** Everything a supplier's totals depend on. */
export async function supplierState(tx: Db, supplierId: string) {
  const [supplier] = await tx.select({ active: suppliers.active }).from(suppliers).where(eq(suppliers.id, supplierId));
  const payments = await tx
    .select({ id: supplierPayments.id, po: supplierPayments.purchaseOrderId, kind: supplierPayments.kind, cents: supplierPayments.amountCents, on: supplierPayments.paidOn, reverses: supplierPayments.reversesId })
    .from(supplierPayments)
    .where(eq(supplierPayments.supplierId, supplierId))
    .orderBy(asc(supplierPayments.id));
  return { supplier, orders: await orderSnaps(tx, supplierId), payments };
}

/** A hash of the entry and of everything its totals depend on. */
async function fingerprint(tx: Db, e: PurchasingEntry, s: Subject): Promise<string> {
  const extra: Record<string, unknown> = {};
  if (e.action === "delivery") {
    extra.stock = await tx
      .select({ id: stockAccounts.id, supplier: stockAccounts.supplierId, receipt: stockAccounts.purchaseReceiptId, review: stockAccounts.reviewStatus, used: stockAccounts.used, cost: stockAccounts.unitCostCents })
      .from(stockAccounts)
      .where(inArray(stockAccounts.id, e.stockAccountIds))
      .orderBy(asc(stockAccounts.id));
  }
  // The order's number comes from how many there are, whoever they are from.
  if (e.action === "purchase_order") extra.orders = Number((await tx.select({ n: count() }).from(purchaseOrders))[0].n);
  // A reversal is dated the day it is saved.
  if (e.action === "reversal") extra.today = shopToday();
  return hash(canonical({ e, ...(await supplierState(tx, s.supplierId)), ...extra }));
}

export type Totals = { supplier: Record<string, string | number>; orders: Record<string, string | number | boolean>[] };

/** What the owner is shown, from the same functions as the Purchasing page. */
export async function totals(tx: Db, s: Subject, orderIds: string[]): Promise<Totals> {
  const b = (await supplierBalances(tx)).get(s.supplierId);
  const snaps = (await orderSnaps(tx, s.supplierId)).filter((x) => orderIds.includes(x.po.id));
  return {
    supplier: {
      name: s.supplierName,
      paid: formatMoney((b?.cashPaidCents ?? 0) - (b?.refundsCents ?? 0)),
      received_value: formatMoney(b?.receivedValueCents ?? 0),
      payable: formatMoney(b?.payableCents ?? 0),
      unused_advance: formatMoney(b?.advanceOutstandingCents ?? 0),
      units_due: b?.unitsOwed ?? 0,
    },
    orders: snaps.map((x) => ({
      order: x.po.reference,
      status: STATUS_LABEL[x.status],
      units_ordered: x.po.units,
      units_accepted: x.counts.accepted,
      units_waiting_for_review: x.counts.pending,
      units_rejected: x.counts.rejected,
      units_due: x.figures.unitsOwed,
      paid: formatMoney(x.figures.cashPaidCents - x.figures.refundsCents),
      payable: formatMoney(x.figures.payableCents),
      unused_advance: formatMoney(x.figures.advanceOutstandingCents),
      left_to_pay_in_full: formatMoney(x.figures.remainingToPayCents),
      ...(x.po.isTest ? { practice: true } : {}),
    })),
  };
}

type DayPayment = { payment_id: string; amount: string; kind: string; paid_on: string; order: string | null };
/**
 * Entries this transfer may already be recorded as. The shop's own check looks
 * at one line at a time, so a transfer split differently the second time would
 * pass it. This also compares the total, and the day's entries added up.
 */
async function lookalikes(tx: Db, e: Extract<PurchasingEntry, { action: "payment" }>): Promise<DayPayment[]> {
  const reversal = alias(supplierPayments, "reversal");
  const day = (
    await tx
      .select({ id: supplierPayments.id, cents: supplierPayments.amountCents, kind: supplierPayments.kind, on: supplierPayments.paidOn, ref: supplierPayments.reference, order: purchaseOrders.reference })
      .from(supplierPayments)
      .leftJoin(purchaseOrders, eq(purchaseOrders.id, supplierPayments.purchaseOrderId))
      .where(
        and(
          eq(supplierPayments.supplierId, e.supplierId),
          inArray(supplierPayments.kind, ["advance", "payment"]),
          eq(supplierPayments.paidOn, e.paidOn),
          isNull(supplierPayments.reversesId),
          notExists(tx.select({ id: reversal.id }).from(reversal).where(eq(reversal.reversesId, supplierPayments.id))),
        ),
      )
      .orderBy(asc(supplierPayments.id))
  ).filter((p) => !p.ref || !e.reference || p.ref.trim() === e.reference);
  const twins = new Set<string>();
  for (const l of e.lines) {
    const t = await findTwinPayment(tx, { supplierId: e.supplierId, kind: e.kind, amountCents: l.amountCents, paidOn: e.paidOn, reference: e.reference });
    if (t) twins.add(t.id);
  }
  const amounts = new Set([e.totalCents, ...e.lines.map((l) => l.amountCents)]);
  const together = day.length > 1 && day.reduce((n, p) => n + p.cents, 0) === e.totalCents;
  return day
    .filter((p) => together || twins.has(p.id) || amounts.has(p.cents))
    .map((p) => ({ payment_id: p.id, amount: formatMoney(p.cents), kind: p.kind, paid_on: p.on, order: p.order }));
}

async function apply(tx: Db, e: PurchasingEntry, s: Subject, userId: string, key: string): Promise<Saved> {
  const via = "connector" as const;
  if (e.action === "purchase_order") {
    const [sup] = await tx.select({ active: suppliers.active }).from(suppliers).where(eq(suppliers.id, e.supplierId));
    if (!sup?.active) throw new ConnectorError("That supplier is switched off. Turn it on in Suppliers first.");
    const r = must(
      await createPurchaseOrder(tx, { supplierId: e.supplierId, units: e.units, unitPriceCents: e.unitPriceCents, paymentTerms: e.paymentTerms, expectedOn: e.expectedOn, notes: e.notes, actorUserId: userId, idempotencyKey: key, via }),
    );
    return {
      ids: [{ type: "purchase_order", id: r.id }],
      orderIds: [r.id],
      reference: r.reference,
      warnings: [],
      audits: [{ action: "purchase_order.created", entityType: "purchase_order", entityId: r.id, metadata: { reference: r.reference, what: `Purchase order ${r.reference}: ${plural(e.units, "account")} at ${formatMoney(e.unitPriceCents)}` } }],
    };
  }
  if (e.action === "delivery") {
    const legacy = await tx.select({ id: stockAccounts.id }).from(stockAccounts).where(and(inArray(stockAccounts.id, e.stockAccountIds), eq(stockAccounts.reviewStatus, "legacy_unverified")));
    if (legacy.length) throw new ConnectorError("Some of those accounts were loaded before reviews began and cannot go on a delivery. Use list_unlinked_stock and pick again.");
    const r = must(await recordReceipt(tx, { poId: e.purchaseOrderId, stockAccountIds: e.stockAccountIds, receivedOn: e.receivedOn, note: e.note, actorUserId: userId, idempotencyKey: key, via }));
    return {
      ids: [{ type: "delivery", id: r.receiptId }],
      orderIds: s.orderIds,
      warnings: [],
      audits: [{ action: "purchase_order.receipt_recorded", entityType: "purchase_order", entityId: e.purchaseOrderId, metadata: { receiptId: r.receiptId, units: r.linked, what: `Delivery of ${plural(r.linked, "account")} from ${s.supplierName}` } }],
    };
  }
  if (e.action === "payment") {
    const orders = e.lines.map((l) => l.purchaseOrderId);
    if (e.lines.length < 1 || e.lines.length > MAX_LINES) throw new ConnectorError(`Split a transfer over 1 to ${MAX_LINES} lines.`);
    if (new Set(orders).size !== orders.length) throw new ConnectorError("Two lines are for the same order. Put them together in one line.");
    const sum = e.lines.reduce((n, l) => n + l.amountCents, 0);
    if (sum !== e.totalCents) throw new ConnectorError(`The lines add up to ${formatMoney(sum)}, but the transfer is ${formatMoney(e.totalCents)}. They must be the same.`);
    const real = orders.filter((o): o is string => o !== null);
    const practice = real.length ? await tx.select({ isTest: purchaseOrders.isTest }).from(purchaseOrders).where(inArray(purchaseOrders.id, real)) : [];
    if (practice.some((o) => o.isTest) && (orders.includes(null) || practice.some((o) => !o.isTest))) throw new ConnectorError("One transfer cannot mix a practice order with real ones.");
    // Checked for the whole transfer before any line is in, so two equal lines
    // of one transfer never look like duplicates of each other.
    const matches = await lookalikes(tx, e);
    if (matches.length && !e.confirmedNotDuplicate) {
      throw new ConnectorError(
        "This looks like money that is already recorded: same supplier and day, and a matching amount. Show the owner the matches. Only if they say it is a separate payment, prepare it again with confirmedNotDuplicate true.",
        { matches },
      );
    }
    const out: Saved = {
      ids: [],
      orderIds: s.orderIds,
      warnings: matches.length ? [`This looks like ${matches.map((m) => `${m.amount} recorded for ${m.paid_on}${m.order ? ` on ${m.order}` : ""}`).join(", and ")}. It will be saved as a separate payment.`] : [],
      audits: [],
    };
    for (const [i, l] of e.lines.entries()) {
      const part = e.lines.length > 1 ? `Part ${i + 1} of ${e.lines.length} of one ${formatMoney(e.totalCents)} transfer` : null;
      const r = must<{ id: string }>(
        await recordPayment(tx, {
          supplierId: e.supplierId,
          purchaseOrderId: l.purchaseOrderId,
          kind: e.kind,
          amountCents: l.amountCents,
          method: e.method,
          reference: e.reference,
          paidOn: e.paidOn,
          note: [e.note, part].filter(Boolean).join(". ") || null,
          confirmedNotDuplicate: part !== null || e.confirmedNotDuplicate,
          actorUserId: userId,
          idempotencyKey: `${key}:${i + 1}`,
          via,
        }),
      );
      out.ids.push({ type: "payment", id: r.id });
      out.audits.push({
        action: "supplier_payment.recorded",
        entityType: "supplier_payment",
        entityId: r.id,
        metadata: { kind: e.kind, amountCents: l.amountCents, transferCents: e.totalCents, line: i + 1, lines: e.lines.length, what: `${e.kind === "advance" ? "Advance" : "Payment"} of ${formatMoney(l.amountCents)} to ${s.supplierName}${part ? `, part ${i + 1} of ${e.lines.length}` : ""}` },
      });
    }
    return out;
  }
  const [orig] = await tx.select({ cents: supplierPayments.amountCents, kind: supplierPayments.kind }).from(supplierPayments).where(eq(supplierPayments.id, e.paymentId));
  if (orig.kind !== "advance" && orig.kind !== "payment") throw new ConnectorError("Only a payment or an advance can be reversed here. Reverse a refund or credit in Purchasing.");
  const r = must(await reversePayment(tx, e.paymentId, e.reason, userId, via));
  return {
    ids: [{ type: "reversal", id: r.id }],
    orderIds: s.orderIds,
    warnings: [],
    audits: [{ action: "supplier_payment.reversed", entityType: "supplier_payment", entityId: e.paymentId, metadata: { reversalId: r.id, what: `Reversed the ${formatMoney(orig.cents)} entry for ${s.supplierName}` } }],
  };
}

// ---------------------------------------------------------------- the preview in words

async function describe(db: Database, e: PurchasingEntry, r: Run<Subject, Totals>): Promise<string[]> {
  const name = r.subject.supplierName;
  const orderName = async (id: string | null) => {
    if (!id) return "not tied to one order";
    const [po] = await db.select({ reference: purchaseOrders.reference }).from(purchaseOrders).where(eq(purchaseOrders.id, id));
    return po?.reference ?? id;
  };
  const lines: string[] = [];
  if (e.action === "purchase_order") {
    lines.push(
      `New purchase order ${r.saved.reference} with ${name}: ${plural(e.units, "account")} at ${formatMoney(e.unitPriceCents)} each, ${formatMoney(e.units * e.unitPriceCents)} in total.`,
      e.paymentTerms === "prepay" ? "Terms: prepay." : "Terms: pay after receipt.",
      ...(e.expectedOn ? [`Expected on ${e.expectedOn}.`] : []),
      ...(e.notes ? [`Note: ${e.notes}`] : []),
      "It is saved as a draft and nothing is sent to the supplier. Mark it ordered in Purchasing before a delivery can go on it.",
    );
  } else if (e.action === "delivery") {
    lines.push(
      `Delivery of ${plural(e.stockAccountIds.length, "account")} from ${name} on ${await orderName(e.purchaseOrderId)}, arrived ${e.receivedOn}.`,
      ...(e.note ? [`Note: ${e.note}`] : []),
      "An account with no cost yet takes the order's agreed price. Accounts still wait for your review in Inventory, and you owe for them once you approve them.",
      "A saved delivery cannot be undone from here or in Purchasing, so check the count first.",
    );
  } else if (e.action === "payment") {
    lines.push(
      MOVES_NO_MONEY,
      `${e.kind === "advance" ? "Advance" : "Payment"} of ${formatMoney(e.totalCents)} to ${name} on ${e.paidOn}${e.method ? ` by ${e.method}` : ""}${e.reference ? `, reference ${e.reference}` : ""}.`,
    );
    for (const l of e.lines) lines.push(`${formatMoney(l.amountCents)}: ${await orderName(l.purchaseOrderId)}.`);
    if (e.note) lines.push(`Note: ${e.note}`);
    lines.push("A mistake is fixed with a reversal. Nothing is deleted.");
  } else {
    const [p] = await db.select({ cents: supplierPayments.amountCents, kind: supplierPayments.kind, on: supplierPayments.paidOn }).from(supplierPayments).where(eq(supplierPayments.id, e.paymentId));
    lines.push(
      `Reverse the ${p.kind} entry of ${formatMoney(p.cents)} for ${name} from ${p.on}. Reason: ${e.reason}`,
      "This adds an opposite entry dated today. The first entry stays on record. It moves no money, and a reversal cannot itself be reversed.",
    );
  }
  if (r.after.orders.some((o) => o.practice)) lines.push("This is a practice order, so it is left out of the supplier's totals.");
  lines.push(...r.saved.warnings.map((w) => `Warning: ${w}`), ...position(r));
  return lines;
}

/** Where the owner stands with the supplier, before and after. */
export function position(r: Run<Subject, Totals>): string[] {
  const b = r.before.supplier;
  const a = r.after.supplier;
  const lines: string[] = [];
  lines.push(`Before: paid ${b.paid}, payable ${b.payable}, unused advance ${b.unused_advance}, ${plural(Number(b.units_due), "unit")} due.`);
  lines.push(`After: paid ${a.paid}, payable ${a.payable}, unused advance ${a.unused_advance}, ${plural(Number(a.units_due), "unit")} due.`);
  return lines;
}

export const purchasing: Kind<PurchasingEntry, Subject, Totals> = {
  needs: "write",
  open: subjectOf,
  state: fingerprint,
  totals: (tx, s, saved) => totals(tx, s, saved ? saved.orderIds : s.orderIds),
  apply,
  describe,
  receipt: (e): Record<string, string> => (e.action === "payment" || e.action === "reversal" ? { money: "No money was moved." } : {}),
};
