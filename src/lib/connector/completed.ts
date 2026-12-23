import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { accountSlots, credentials, deliverables, orders, partners } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { markAccountDelivered, setUpSlots } from "@/lib/inventory/slots";
import { fulfilledDateToInstant, shopToday } from "@/lib/orders/status";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import { settleOrderPaid } from "@/lib/payments/mark-paid";
import type { Db } from "@/lib/purchasing/store";
import type { SaleRef } from "@/lib/sources/store";
import { ConnectorError, must, plural, type Kind, type Run, type Saved } from "./kit";
import { parseSaleId, saleId } from "./records";
import { holdSale, holdSalesList, moneyLines, saleTotals, type HeldSale, type SaleTotals } from "./sale";
import { cents, day, dollars, entry, text, type Tool } from "./tool";

/**
 * Things that already happened outside the shop: the owner handed an account
 * over, or a buyer paid. Recording one sends no login, no email and no alert,
 * and moves no money. Anything that would show someone a login is refused.
 */
export type CompletedEntry =
  | { action: "account_delivery"; ref: SaleRef; accountIds: string[] | null; deliveredOn: string }
  | { action: "order_payment"; ref: SaleRef; amountCents: number; reference: string };
type Unit = { ref: string; delivered: Date | null; status: string | null; hasLogin: boolean };
type S = { sale: HeldSale; units: Unit[]; toSetUp: number };

async function unitsOf(tx: Db, ref: SaleRef): Promise<Unit[]> {
  if (ref.kind === "order") {
    const rows = await tx
      .select({ id: deliverables.id, at: deliverables.deliveredAt, status: deliverables.status, login: credentials.id })
      .from(deliverables)
      .leftJoin(credentials, eq(credentials.deliverableId, deliverables.id))
      .where(eq(deliverables.orderId, ref.id))
      .orderBy(asc(deliverables.createdAt), asc(deliverables.id));
    await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.orderId, ref.id)).orderBy(asc(deliverables.id)).for("update");
    return rows.map((r) => ({ ref: `d:${r.id}`, delivered: r.at, status: r.status, hasLogin: r.login !== null }));
  }
  const rows = await tx
    .select({ id: accountSlots.id, at: accountSlots.deliveredAt })
    .from(accountSlots)
    .where(eq(ref.kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId, ref.id))
    .orderBy(asc(accountSlots.position))
    .for("update");
  return rows.map((r) => ({ ref: `s:${r.id}`, delivered: r.at, status: null, hasLogin: false }));
}

async function open(tx: Db, e: CompletedEntry): Promise<S> {
  if (e.action === "order_payment") {
    await holdSalesList(tx);
    const sale = await holdSale(tx, e.ref);
    if (e.ref.kind !== "order") throw new ConnectorError(sale.payment ? "A partner's payment link confirms its own payment. It cannot be marked paid here." : "A sale typed in by hand is already counted as paid.");
    const row = sale.row as typeof orders.$inferSelect;
    if (row.paymentStatus !== "pending") throw new ConnectorError(row.paymentStatus === "paid" ? "That order is already paid." : `That order is ${row.paymentStatus}, so a payment cannot be recorded on it here.`);
    if (row.paymentMethod === "stripe" || row.paymentMethod === "blitz") throw new ConnectorError("That order is paid by card, which the shop confirms by itself.");
    return { sale, units: [], toSetUp: 0 };
  }
  const sale = await holdSale(tx, e.ref);
  if (sale.payment && sale.payment !== "paid") throw new ConnectorError("That order is not paid, so no delivery can be recorded on it.");
  if (sale.partnerId) {
    const [p] = await tx.select({ portal: partners.portalEnabledAt }).from(partners).where(eq(partners.id, sale.partnerId));
    if (p?.portal) throw new ConnectorError("This partner has a portal, where a delivery opens the login to them. Record it on the partner's page in the shop admin.");
  }
  const units = await unitsOf(tx, e.ref);
  const toSetUp = e.ref.kind === "order" || units.length ? 0 : (sale.accounts ?? 0);
  if (!units.length && sale.older) throw new ConnectorError("This sale is from before accounts were tracked one by one, so there is no delivery to record.");
  if (!units.length && !toSetUp) throw new ConnectorError("This sale has no number of accounts. Correct that first.");
  if (toSetUp && e.accountIds) throw new ConnectorError("One of those accounts is not on this sale. Use get_sale to get the ids.");
  return { sale, units, toSetUp };
}

async function apply(tx: Db, e: CompletedEntry, s: S, userId: string): Promise<Saved> {
  if (e.action === "order_payment") {
    const row = s.sale.row as typeof orders.$inferSelect;
    if (e.amountCents !== row.totalCents) throw new ConnectorError(`This order is for ${formatMoney(row.totalCents)}, and ${formatMoney(e.amountCents)} was given. Only the full amount can be recorded.`);
    // The records only. The email, the alert and the app messages are in markOrderPaid, which is not used here.
    const r = await tx.transaction((t) => settleOrderPaid(t, row.id, { method: row.paymentMethod, zelleReference: e.reference, confirmedByUserId: userId }));
    if (r.alreadyPaid) throw new ConnectorError("That order is already paid.");
    return {
      ids: [{ type: "sale", id: s.sale.saleId }],
      orderIds: [],
      reference: row.orderCode,
      warnings: [],
      audits: [{ action: `order.mark_paid_${row.paymentMethod}`, entityType: "order", entityId: row.id, metadata: { orderCode: row.orderCode, totalCents: row.totalCents, what: `Recorded that ${row.orderCode} was paid: ${formatMoney(row.totalCents)} by ${paymentMethodLabel(row.paymentMethod)}` } }],
    };
  }
  const at = fulfilledDateToInstant(e.deliveredOn);
  if (!at || (e.deliveredOn !== shopToday() && at.toISOString().slice(0, 10) !== e.deliveredOn)) throw new ConnectorError("Use a real day that is not in the future.");
  if (e.deliveredOn < s.sale.day) throw new ConnectorError("The delivery cannot be before the sale.");
  let units = s.units;
  if (s.toSetUp) {
    const r = await setUpSlots(tx, { kind: e.ref.kind as "bulk" | "manual", parentId: e.ref.id, count: s.toSetUp });
    if (!r.ok) throw new ConnectorError(r.error);
    units = await unitsOf(tx, e.ref);
  }
  const picked = e.accountIds ? e.accountIds.map((key) => units.find((u) => u.ref === key)) : units.filter((u) => !u.delivered && u.status !== "replaced");
  if (picked.some((u) => !u)) throw new ConnectorError("One of those accounts is not on this sale. Use get_sale to get the ids.");
  if (!picked.length) throw new ConnectorError("Every account on this sale is already delivered.");
  for (const u of picked as Unit[]) {
    if (u.delivered || u.status === "delivered" || u.status === "replaced") throw new ConnectorError("One of those accounts already has a delivery. Its day can only be changed in the shop admin, because that moves the warranty.");
    // On the site a delivered account with a login attached opens that login to the buyer.
    if (u.hasLogin && u.status === "pending") throw new ConnectorError("One of those accounts has a login attached that the buyer cannot see yet. Marking it delivered would show it to them, so do that in the shop admin.");
    const [kind, key] = [u.ref[0], u.ref.slice(2)];
    must(await markAccountDelivered(tx, { ref: kind === "d" ? { deliverableId: key } : { slotId: key }, at }));
  }
  return {
    ids: s.toSetUp ? [{ type: "sale", id: s.sale.saleId }] : (picked as Unit[]).map((u) => ({ type: "account", id: u.ref })),
    orderIds: [],
    warnings: [],
    audits: (picked as Unit[]).map((u) => ({ action: "account.delivered_marked", entityType: u.ref[0] === "d" ? "deliverable" : "account_slot", entityId: u.ref.slice(2), metadata: { day: e.deliveredOn, what: `Recorded the delivery of an account on ${s.sale.label}` } })),
  };
}

type Account = { number: number; delivered_on: string | null; warranty_ends: string };
const accounts = (t: SaleTotals) => (t.sale?.each_account ?? []) as Account[];

async function describe(_: unknown, e: CompletedEntry, r: Run<S, SaleTotals>): Promise<string[]> {
  const label = r.subject.sale.label;
  if (e.action === "order_payment") {
    const p = r.after.sale?.profit as { commission: string; contribution: string; accuracy: string } | null;
    const row = r.subject.sale.row as typeof orders.$inferSelect;
    return [
      `Record that ${label} was paid in full: ${formatMoney(e.amountCents)} by ${paymentMethodLabel(row.paymentMethod)}, reference ${e.reference}.`,
      `The order becomes paid today and ${plural(row.quantity, "account")} will wait to be delivered.`,
      p ? `Commission under the shop's own rules: ${p.commission}. Contribution: ${p.contribution} (${p.accuracy}).` : "This is a test buyer, so it is left out of the totals.",
      "This moves no money and tells nobody: the buyer does not get the usual confirmation email. To send that email, mark it paid in the shop admin instead.",
      "It cannot be undone from here.",
      ...moneyLines(r),
    ];
  }
  const was = accounts(r.before);
  const now = accounts(r.after).filter((a) => a.delivered_on && !was.find((w) => w.number === a.number)?.delivered_on);
  return [
    `Record that ${plural(now.length, "account")} on ${label} already reached the buyer on ${e.deliveredOn}.`,
    ...now.map((a) => `Account ${a.number}: warranty ends ${a.warranty_ends}.`),
    ...(r.subject.toSetUp ? [`This also sets up the ${plural(r.subject.toSetUp, "account")} on this sale, so each has its own line.`] : []),
    "This only writes down that it happened. No login, email or message is sent, and no stock account is assigned.",
    "It cannot be undone from here. The day can be corrected in the shop admin.",
  ];
}

export const completed: Kind<CompletedEntry, S, SaleTotals> = {
  needs: "completed",
  open,
  state: async (_, e, s) => ({ e, s }),
  totals: (tx, s, _saved, e) => saleTotals(tx, e.ref, e.action === "order_payment" ? shopToday() : s.sale.day),
  apply,
  describe,
  receipt: (e): Record<string, string> => (e.action === "order_payment" ? { money: "No money was moved and nobody was told." } : { sent: "Nothing was sent." }),
};

export const COMPLETED_TOOLS: Record<string, Tool> = {
  prepare_delivered: entry(
    "Prepare a record that accounts on a paid sale already reached the buyer. It sends no login and no message. It starts the warranty on that day. Leave out account_ids for every account not delivered yet. Never use it for a delivery that still has to happen.",
    z.strictObject({ sale_id: saleId, account_ids: z.array(z.string().min(3).max(80)).min(1).max(100).optional(), delivered_on: day.describe("The day the buyer got it. Not in the future.") }),
    (a) => ({ action: "account_delivery", ref: parseSaleId(a.sale_id), accountIds: a.account_ids ? [...new Set(a.account_ids)].sort() : null, deliveredOn: a.delivered_on }),
  ),
  prepare_order_payment: entry(
    "Prepare a record that the owner already received the full payment for an unpaid site order by Zelle, PayPal, Venmo or Cash App. It moves no money and the buyer gets no email. Only when the owner says the money arrived.",
    z.strictObject({ sale_id: saleId, amount_received: dollars, reference: text(120).describe("The transfer's reference. Never an account number.") }),
    (a) => ({ action: "order_payment", ref: parseSaleId(a.sale_id), amountCents: cents(a.amount_received, "The amount"), reference: a.reference ?? "unreferenced" }),
  ),
};
