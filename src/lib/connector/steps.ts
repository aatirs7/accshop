import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { purchaseOrders, purchaseReceipts, purchaseUnitOutcomes, stockAccounts, suppliers } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { shopDateString } from "@/lib/orders/status";
import { OUTCOME_LABEL, UNIT_OUTCOMES, type UnitOutcome } from "@/lib/purchasing/math";
import { cancelPurchaseOrder, markOrdered, recordUnitOutcome, type Db } from "@/lib/purchasing/store";
import { ConnectorError, must, plural, type Kind, type Run, type Saved } from "./kit";
import { lockSupplier, position, supplierState, totals, type Subject, type Totals } from "./purchasing";
import { canonical, hash } from "./rules";
import { entry, id, read, reason, words, type Tool } from "./tool";

/** Steps on a purchase order that already exists. The Purchasing page's own functions do the work. */
export type StepEntry =
  | { action: "order_placed"; purchaseOrderId: string }
  | { action: "order_cancelled"; purchaseOrderId: string; reason: string }
  | { action: "unit_outcome"; purchaseOrderId: string; stockAccountId: string; outcome: UnitOutcome; note: string | null };

async function open(tx: Db, e: StepEntry): Promise<Subject> {
  const [po] = await tx.select({ supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(eq(purchaseOrders.id, e.purchaseOrderId));
  if (!po) throw new ConnectorError("Purchase order not found. Use list_purchase_orders to get its id.");
  return { ...(await lockSupplier(tx, po.supplierId)), orderIds: [e.purchaseOrderId] };
}

async function state(tx: Db, e: StepEntry, s: Subject) {
  const unit =
    e.action === "unit_outcome"
      ? await tx.select({ review: stockAccounts.reviewStatus, outcome: purchaseUnitOutcomes.id }).from(stockAccounts).leftJoin(purchaseUnitOutcomes, eq(purchaseUnitOutcomes.stockAccountId, stockAccounts.id)).where(eq(stockAccounts.id, e.stockAccountId))
      : null;
  return hash(canonical({ e, unit, ...(await supplierState(tx, s.supplierId)) }));
}

async function apply(tx: Db, e: StepEntry, s: Subject, userId: string): Promise<Saved> {
  const poId = e.purchaseOrderId;
  const [po] = await tx.select({ reference: purchaseOrders.reference }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  const saved = (action: string, what: string, metadata: Record<string, string | number> = {}): Saved => ({
    ids: [{ type: "purchase_order", id: poId }],
    orderIds: s.orderIds,
    reference: po.reference,
    warnings: [],
    audits: [{ action, entityType: "purchase_order", entityId: poId, metadata: { ...metadata, what } }],
  });
  if (e.action === "order_placed") {
    must(await markOrdered(tx, poId, userId, "connector"));
    return saved("purchase_order.ordered", `Marked ${po.reference} as ordered`);
  }
  if (e.action === "order_cancelled") {
    const r = must<{ unitsCancelled: number }>(await cancelPurchaseOrder(tx, poId, e.reason, userId, "connector"));
    return saved("purchase_order.cancelled", `Cancelled ${po.reference}: ${plural(r.unitsCancelled, "unit")} no longer due`, { unitsCancelled: r.unitsCancelled });
  }
  must(await recordUnitOutcome(tx, { poId, stockAccountId: e.stockAccountId, outcome: e.outcome, note: e.note, actorUserId: userId, via: "connector" }));
  return saved("purchase_order.unit_outcome", `Rejected unit on ${po.reference}: ${OUTCOME_LABEL[e.outcome]}`, { stockAccountId: e.stockAccountId, outcome: e.outcome });
}

async function describe(_: unknown, e: StepEntry, r: Run<Subject, Totals>): Promise<string[]> {
  const ref = r.saved.reference;
  const name = r.subject.supplierName;
  const [was, now] = [r.before.orders[0], r.after.orders[0]];
  const lines =
    e.action === "order_placed"
      ? [`Mark ${ref} with ${name} as ordered. Deliveries can go on it after that.`, "This only records that you placed it. Nothing is sent to the supplier.", "A mistake cannot be set back to draft. The order can be cancelled instead."]
      : e.action === "order_cancelled"
        ? [
            `Cancel ${ref} with ${name}. Reason: ${e.reason}`,
            `${plural(Number(was.units_due), "unit")} still due will no longer be expected. Accounts already accepted stay, and stay owed for.`,
            ...(now.unused_advance === formatMoney(0) ? [] : [`${now.unused_advance} already paid stays recorded as held by the supplier, until you record a refund or use it.`]),
            "Nothing is sent to the supplier. A cancelled order cannot be opened again.",
          ]
        : [`Rejected unit on ${ref} with ${name}: ${OUTCOME_LABEL[e.outcome]}.`, ...(e.note ? [`Note: ${e.note}`] : []), "Nothing is sent to the supplier and no money moves. An outcome cannot be changed once it is saved."];
  return [...lines, `Order status: ${was.status}, then ${now.status}.`, ...position(r)];
}

export const steps: Kind<StepEntry, Subject, Totals> = { needs: "steps", open, state, totals: (tx, s) => totals(tx, s, s.orderIds), apply, describe };

export const STEP_TOOLS: Record<string, Tool> = {
  list_rejected_units: read(
    "Rejected accounts that came on a purchase order and have no outcome yet: ids, order, supplier and the day they arrived. Nothing about the account itself.",
    z.strictObject({ purchase_order_id: id.optional() }),
    async (db, a) => {
      const rows = await db
        .select({ id: stockAccounts.id, po: purchaseOrders.id, order: purchaseOrders.reference, supplier: suppliers.name, on: purchaseReceipts.receivedOn, at: stockAccounts.reviewedAt })
        .from(stockAccounts)
        .innerJoin(purchaseReceipts, eq(purchaseReceipts.id, stockAccounts.purchaseReceiptId))
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReceipts.purchaseOrderId))
        .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
        .leftJoin(purchaseUnitOutcomes, eq(purchaseUnitOutcomes.stockAccountId, stockAccounts.id))
        .where(and(eq(stockAccounts.reviewStatus, "rejected"), isNull(purchaseUnitOutcomes.id), a.purchase_order_id ? eq(purchaseOrders.id, a.purchase_order_id) : undefined))
        .orderBy(asc(purchaseReceipts.receivedOn), asc(stockAccounts.id))
        .limit(200);
      return { units: rows.map((r) => ({ stock_account_id: r.id, purchase_order_id: r.po, order: r.order, supplier: r.supplier, arrived_on: r.on, rejected_on: r.at ? shopDateString(r.at) : null })) };
    },
  ),
  prepare_order_placed: entry("Prepare marking a draft purchase order as ordered, after the owner placed it with the supplier. Nothing is sent.", z.strictObject({ purchase_order_id: id }), (a) => ({ action: "order_placed", purchaseOrderId: a.purchase_order_id })),
  prepare_order_cancelled: entry("Prepare cancelling a purchase order. Units still due stop being expected. It cannot be undone.", z.strictObject({ purchase_order_id: id, reason }), (a) => ({ action: "order_cancelled", purchaseOrderId: a.purchase_order_id, reason: a.reason })),
  prepare_unit_outcome: entry(
    "Prepare what happens with one rejected account: replace (the supplier still owes one), credit, refund (expected back), or write_off. It cannot be undone. Take the ids from list_rejected_units.",
    z.strictObject({ purchase_order_id: id, stock_account_id: id, outcome: z.enum(UNIT_OUTCOMES), note: words(500) }),
    (a) => ({ action: "unit_outcome", purchaseOrderId: a.purchase_order_id, stockAccountId: a.stock_account_id, outcome: a.outcome, note: a.note }),
  ),
};
