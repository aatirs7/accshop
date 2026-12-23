import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { deliverables, orders, products, purchaseOrders, purchaseReceipts, stockAccounts, users, warrantyClaims } from "@/lib/db/schema";
import { rejectStock } from "@/lib/inventory/store";
import { syncStatusForStock, type Db } from "@/lib/purchasing/store";
import { shopDateString } from "@/lib/orders/status";
import { ConnectorError, type Kind, type Run, type Saved } from "./kit";
import { cleanName } from "./records";
import { lockSupplier, position, supplierState, totals as supplierTotals, type Subject, type Totals } from "./purchasing";
import { entry, id, reason, words, type Tool } from "./tool";

/** A claim put in review, and a stock account that failed the owner's check. Deciding a claim stays in the admin, because that emails the buyer. */
export type CareEntry = { action: "claim_review"; claimId: string; note: string | null } | { action: "stock_rejection"; stockAccountId: string; reason: string };
type Claim = { kind: "claim"; row: typeof warrantyClaims.$inferSelect; code: string; name: string };
type Stock = { kind: "stock"; supplier: Subject; product: string; productId: string; addedOn: string; order: string | null; row: unknown };
type S = Claim | Stock;
type T = { claim: { order_code: string; state: string; note_added: boolean } } | ({ stock: Record<string, string | number> } & Totals);
const word = (s: string) => s.replace("_", " ");

async function open(tx: Db, e: CareEntry): Promise<S> {
  if (e.action === "claim_review") {
    const [row] = await tx.select().from(warrantyClaims).where(eq(warrantyClaims.id, e.claimId)).for("update");
    if (!row) throw new ConnectorError("Claim not found. Use list_claims to get its id.");
    const [o] = await tx.select({ code: orders.orderCode, name: users.name }).from(orders).innerJoin(users, eq(users.id, orders.userId)).innerJoin(deliverables, eq(deliverables.id, row.deliverableId)).where(eq(orders.id, row.orderId));
    return { kind: "claim", row, code: o.code, name: cleanName(o.name) };
  }
  const [at] = await tx.select({ supplierId: stockAccounts.supplierId }).from(stockAccounts).where(eq(stockAccounts.id, e.stockAccountId));
  if (!at) throw new ConnectorError("Stock account not found. Use list_stock_to_check to get its id.");
  const held = await lockSupplier(tx, at.supplierId);
  const [row] = await tx
    .select({ status: stockAccounts.reviewStatus, used: stockAccounts.used, receipt: stockAccounts.purchaseReceiptId, cost: stockAccounts.unitCostCents, productId: stockAccounts.productId, at: stockAccounts.createdAt })
    .from(stockAccounts)
    .where(eq(stockAccounts.id, e.stockAccountId))
    .for("update");
  const [p] = await tx.select({ name: products.name }).from(products).where(eq(products.id, row.productId));
  const [po] = row.receipt ? await tx.select({ id: purchaseOrders.id, reference: purchaseOrders.reference }).from(purchaseReceipts).innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReceipts.purchaseOrderId)).where(eq(purchaseReceipts.id, row.receipt)) : [];
  if (row.used) throw new ConnectorError("That account is assigned to an order, so it cannot be rejected. Unassign it in the shop admin first.");
  if (row.status === "rejected") throw new ConnectorError("That account is already rejected.");
  return { kind: "stock", supplier: { ...held, orderIds: po ? [po.id] : [] }, product: p.name, productId: row.productId, addedOn: shopDateString(row.at), order: po?.reference ?? null, row };
}

async function totals(tx: Db, s: S, saved: Saved | null, e: CareEntry): Promise<T> {
  if (s.kind === "claim") {
    const [row] = await tx.select({ status: warrantyClaims.status }).from(warrantyClaims).where(eq(warrantyClaims.id, s.row.id));
    return { claim: { order_code: s.code, state: word(row.status), note_added: Boolean(saved && (e as { note: string | null }).note) } };
  }
  const rows = await tx.select({ status: stockAccounts.reviewStatus, n: sql<number>`count(*)` }).from(stockAccounts).where(and(eq(stockAccounts.productId, s.productId), eq(stockAccounts.used, false), inArray(stockAccounts.reviewStatus, ["approved", "pending", "rejected", "legacy_unverified"]))).groupBy(stockAccounts.reviewStatus);
  const n = (k: string) => Number(rows.find((r) => r.status === k)?.n ?? 0);
  return { stock: { product: s.product, ready: n("approved"), waiting_for_check: n("pending"), older_not_checked: n("legacy_unverified"), rejected: n("rejected") }, ...(await supplierTotals(tx, s.supplier, s.supplier.orderIds)) };
}

async function apply(tx: Db, e: CareEntry, s: S, userId: string): Promise<Saved> {
  if (e.action === "claim_review") {
    const c = s as Claim;
    if (c.row.status !== "open" && c.row.status !== "in_review") throw new ConnectorError("That claim is already decided.");
    if (c.row.status === "in_review" && !e.note) throw new ConnectorError("That claim is already in review. Nothing was saved.");
    const line = e.note ? `${shopDateString(new Date())}: ${e.note}` : null;
    const resolutionNotes = [c.row.resolutionNotes, line].filter(Boolean).join("\n") || null;
    if ((resolutionNotes?.length ?? 0) > 5000) throw new ConnectorError("The note on that claim is already full. Shorten it in the shop admin first.");
    await tx.update(warrantyClaims).set({ status: "in_review", resolutionNotes }).where(eq(warrantyClaims.id, e.claimId));
    return { ids: [{ type: "claim", id: e.claimId }], orderIds: [], warnings: [], audits: [{ action: "claim.in_review", entityType: "warranty_claim", entityId: e.claimId, metadata: { orderCode: c.code, quiet: true, what: `Claim on ${c.code} put in review${e.note ? ", with a note" : ""}` } }] };
  }
  const k = s as Stock;
  if (!(await rejectStock(tx, e.stockAccountId, userId, e.reason))) throw new ConnectorError("This account can't be rejected now.");
  await syncStatusForStock(tx, e.stockAccountId, userId, "connector");
  return {
    ids: [{ type: "stock_account", id: e.stockAccountId }],
    orderIds: k.supplier.orderIds,
    warnings: [],
    audits: [{ action: "stock_account.rejected", entityType: "stock_account", entityId: e.stockAccountId, metadata: { what: `Rejected a ${k.product} account from ${k.supplier.supplierName}${k.order ? ` on ${k.order}` : ""}` } }],
  };
}

export const care: Kind<CareEntry, S, T> = {
  needs: "care",
  open,
  state: async (tx, e, s) => ({ e, s, supplier: s.kind === "stock" ? await supplierState(tx, s.supplier.supplierId) : null }),
  totals,
  apply,
  describe: async (_, e, r) => {
    if (e.action === "claim_review") {
      const c = r.subject as Claim;
      return [`Put the claim on ${c.code} (${c.name}) in review. It is ${word(c.row.status)} now.`, ...(e.note ? [`Private note: ${e.note}. It stays until you decide the claim, when the text you write to the buyer replaces it.`] : []), "The buyer is not told. The In review button in the shop admin does email them, and so does deciding a claim, which stays there.", "It cannot be set back to open."];
    }
    const k = r.subject as Stock;
    const [b, a] = [r.before, r.after] as Extract<T, { stock: unknown }>[];
    return [
      `Reject one ${k.product} account from ${k.supplier.supplierName}, added on ${k.addedOn}${k.order ? `, from ${k.order}` : ", not on a purchase order"}. Reason: ${e.reason}`,
      `Ready stock: ${b.stock.ready}, then ${a.stock.ready}. Waiting for a check: ${b.stock.waiting_for_check}, then ${a.stock.waiting_for_check}.`,
      ...(k.order ? ["You no longer owe for it, and the supplier owes another one until you record what happens to it."] : []),
      "Nothing is sent to the supplier, but their own page will show it as Not approved, without your reason. A rejected account cannot be approved again.",
      ...position({ ...r, subject: k.supplier, before: b, after: a } as Run<Subject, Totals>),
    ];
  },
};

export const CARE_TOOLS: Record<string, Tool> = {
  prepare_claim_review: entry("Prepare putting a warranty claim in review, with an optional private note. The buyer is not told. Deciding a claim stays in the shop admin.", z.strictObject({ claim_id: id, note: words(1000) }), (a) => ({ action: "claim_review", claimId: a.claim_id, note: a.note })),
  prepare_stock_rejection: entry("Prepare rejecting one stock account that failed the owner's own check. It leaves the ready stock and cannot be undone. Only when the owner checked it and says so. Approving stays in the shop admin.", z.strictObject({ stock_account_id: id, reason }), (a) => ({ action: "stock_rejection", stockAccountId: a.stock_account_id, reason: a.reason })),
};
