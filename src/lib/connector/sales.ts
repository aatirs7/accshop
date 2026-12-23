import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { accountSlots, bulkSales, deliverables, manualOrders, replacements, suppliers } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { manualTypedProfit } from "@/lib/finance/reports";
import { shopDateString, shopToday } from "@/lib/orders/status";
import type { Db } from "@/lib/purchasing/store";
import { insertBulkSale, insertManualSale, saleDay, updateBulkSale, updateManualSale } from "@/lib/sales/entries";
import type { SaleRef } from "@/lib/sources/store";
import { ConnectorError, plural, type Kind, type Run, type Saved } from "./kit";
import { cleanName, parseSaleId, saleId } from "./records";
import { holdSale, holdSalesList, moneyLines, sameDayAndAmount, saleTotals, type HeldSale, type SaleTotals } from "./sale";
import { cents, day, dollars, entry, id, reason, signedCents, words, type Tool } from "./tool";

/** Sales typed in by hand, and what an account cost. Money figures only: nothing here is paid, sent or handed over. */
type Fields = { name: string; amountCents: number; accounts: number; soldOn: string; profitCents: number | null; supplierId: string | null };
export type SalesEntry =
  | ({ action: "manual_sale"; note: string | null; confirmedNotDuplicate: boolean } & Fields)
  | ({ action: "bulk_sale"; note: string | null; confirmedNotDuplicate: boolean } & Omit<Fields, "supplierId">)
  | { action: "sale_correction"; ref: SaleRef; changes: Partial<Fields>; reason: string }
  | { action: "account_cost"; ref: SaleRef; accountIds: string[]; costCents: number; reason: string };
type S = { sale: HeldSale | null; units: Unit[]; matches: Awaited<ReturnType<typeof sameDayAndAmount>>; supplier: { id: string; name: string } | null; was: Fields | null; day: string };
type Unit = { ref: string; slotId: string; deliverableId: string | null; stock: string | null; cost: number | null; onAccount: number | null; charge: number | null; replacement: boolean };

/** What an order is worth is counted from these, so they are locked with the sale. */
async function unitsOf(tx: Db, sale: SaleRef, wanted: string[]): Promise<Unit[]> {
  const cols = { slotId: accountSlots.id, deliverableId: accountSlots.deliverableId, stock: accountSlots.stockAccountId, cost: accountSlots.unitCostCents, replaces: accountSlots.replacesSlotId };
  const rows =
    sale.kind === "order"
      ? await tx.select({ ...cols, onAccount: deliverables.costCents, replacesAccount: deliverables.replacesDeliverableId }).from(accountSlots).innerJoin(deliverables, eq(deliverables.id, accountSlots.deliverableId)).where(eq(deliverables.orderId, sale.id)).orderBy(asc(accountSlots.id)).for("update")
      : (await tx.select(cols).from(accountSlots).where(eq(sale.kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId, sale.id)).orderBy(asc(accountSlots.id)).for("update")).map((r) => ({ ...r, onAccount: null, replacesAccount: null }));
  const charges = rows.length ? await tx.select({ slot: replacements.slotId, cents: replacements.costCents }).from(replacements).where(inArray(replacements.slotId, rows.map((r) => r.slotId))) : [];
  const all = rows.map((r) => ({ ref: r.deliverableId ? `d:${r.deliverableId}` : `s:${r.slotId}`, slotId: r.slotId, deliverableId: r.deliverableId, stock: r.stock, cost: r.cost, onAccount: r.onAccount, charge: charges.find((c) => c.slot === r.slotId)?.cents ?? null, replacement: (r.replacesAccount ?? r.replaces) !== null }));
  return wanted.map((w) => {
    const u = all.find((x) => x.ref === w);
    if (!u?.stock) throw new ConnectorError("One of those accounts has no stock account assigned on this sale, so its cost is still an estimate. Use get_sale to see which ones have.");
    return u;
  });
}

const supplierOf = async (tx: Db, key: string | null | undefined) => {
  if (!key) return null;
  const [s] = await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, key));
  if (!s) throw new ConnectorError("Supplier not found. Use list_suppliers to get its id.");
  return s;
};

async function open(tx: Db, e: SalesEntry): Promise<S> {
  const none = { units: [], matches: [], supplier: null, was: null };
  if (e.action === "account_cost") {
    const sale = await holdSale(tx, e.ref);
    if (e.ref.kind === "order" ? sale.payment !== "paid" : sale.payment && sale.payment !== "paid") throw new ConnectorError("That order is not paid, so it has no cost to correct.");
    return { ...none, sale, units: await unitsOf(tx, e.ref, e.accountIds), day: sale.day };
  }
  await holdSalesList(tx);
  if (e.action !== "sale_correction") {
    return { ...none, sale: null, matches: await sameDayAndAmount(tx, e.soldOn, e.amountCents), supplier: "supplierId" in e ? await supplierOf(tx, e.supplierId) : null, day: e.soldOn };
  }
  const sale = await holdSale(tx, e.ref);
  if (e.ref.kind === "order") throw new ConnectorError("A site order's price is locked by its checkout. Only manual and bulk sales can be corrected here.");
  if (sale.payment) throw new ConnectorError("This order came from a payment link, so its accounts, total and date are locked.");
  if (e.ref.kind === "bulk" && "supplierId" in e.changes) throw new ConnectorError("A bulk order keeps no supplier of its own.");
  const row = sale.row as typeof manualOrders.$inferSelect & typeof bulkSales.$inferSelect;
  const was: Fields =
    e.ref.kind === "manual"
      ? { name: row.customerName, amountCents: row.amountCents, accounts: row.accounts ?? 0, soldOn: shopDateString(row.soldAt), profitCents: manualTypedProfit(row), supplierId: row.supplierId }
      : { name: row.coachName, amountCents: row.revenueCents, accounts: row.accounts, soldOn: shopDateString(row.soldAt), profitCents: row.profitCents, supplierId: null };
  if (!Object.entries(e.changes).some(([k, v]) => was[k as keyof Fields] !== v)) throw new ConnectorError("That is already what is recorded. Nothing was saved.");
  // Changing the amount or day can make it look like another sale.
  const matches = "amountCents" in e.changes || "soldOn" in e.changes ? await sameDayAndAmount(tx, e.changes.soldOn ?? was.soldOn, e.changes.amountCents ?? was.amountCents, sale.saleId) : [];
  return { ...none, sale, was, matches, supplier: await supplierOf(tx, e.changes.supplierId), day: e.changes.soldOn ?? was.soldOn };
}

const pastDay = (d: string): Date => {
  const at = saleDay(d);
  if (!at || at.toISOString().slice(0, 10) !== d) throw new ConnectorError("That is not a real date.");
  if (d > shopToday()) throw new ConnectorError("A sale cannot be dated in the future.");
  return at;
};
const alike = (m: S["matches"]) => m.map((x) => `${x.sale}, ${x.amount} on ${x.date}`).join("; ");

async function apply(tx: Db, e: SalesEntry, s: S, userId: string): Promise<Saved> {
  if (e.action === "manual_sale" || e.action === "bulk_sale") {
    if (s.matches.length && !e.confirmedNotDuplicate) {
      throw new ConnectorError("A sale of that amount is already recorded on that day. Show the owner the matches. Only if they say it is a separate sale, prepare it again with confirmedNotDuplicate true.", { matches: s.matches });
    }
    const soldAt = pastDay(e.soldOn);
    const made = await tx.transaction((t) =>
      e.action === "manual_sale"
        ? insertManualSale(t, { customerName: e.name, amountCents: e.amountCents, profitCents: e.profitCents ?? 0, profitEntered: e.profitCents !== null, accounts: e.accounts, supplierId: e.supplierId, soldAt, notes: e.note }, null, userId)
        : insertBulkSale(t, { coachName: e.name, accounts: e.accounts, revenueCents: e.amountCents, profitCents: e.profitCents ?? 0, soldAt, notes: e.note }, null, userId),
    );
    const type = e.action === "manual_sale" ? "manual_order" : "bulk_sale";
    return {
      ids: [{ type: "sale", id: `${e.action === "manual_sale" ? "manual" : "bulk"}:${made}` }],
      orderIds: [],
      warnings: s.matches.length ? [`This is the same day and amount as ${alike(s.matches)}. It will be saved as a separate sale.`] : [],
      audits: [{ action: `${type}.created`, entityType: type, entityId: made, metadata: { amountCents: e.amountCents, accounts: e.accounts, soldOn: e.soldOn, what: `${type === "bulk_sale" ? "Bulk order" : "Manual sale"}: ${e.name}, ${plural(e.accounts, "account")}, ${formatMoney(e.amountCents)}` } }],
    };
  }
  const { ref } = e;
  const type = ref.kind === "order" ? "order" : ref.kind === "bulk" ? "bulk_sale" : "manual_order";
  const label = s.sale!.label;
  if (e.action === "account_cost") {
    if (s.units.every((u) => u.cost === e.costCents && (u.charge ?? e.costCents) === e.costCents && (u.deliverableId === null || u.onAccount === e.costCents))) throw new ConnectorError("That is already the recorded cost. Nothing was saved.");
    const slots = s.units.map((u) => u.slotId);
    await tx.update(accountSlots).set({ unitCostCents: e.costCents }).where(inArray(accountSlots.id, slots));
    const onSite = s.units.flatMap((u) => u.deliverableId ?? []);
    if (onSite.length) await tx.update(deliverables).set({ costCents: e.costCents }).where(inArray(deliverables.id, onSite));
    // A replacement's cost is charged once, in the replacements ledger, so it moves there too.
    await tx.update(replacements).set({ costCents: e.costCents }).where(inArray(replacements.slotId, slots));
    return {
      ids: s.units.map((u) => ({ type: "account", id: u.ref })),
      orderIds: [],
      warnings: [],
      audits: s.units.map((u) => ({ action: "slot.cost_corrected", entityType: "account_slot", entityId: u.slotId, metadata: { sale: s.sale!.saleId, beforeCents: u.cost, afterCents: e.costCents, chargeBeforeCents: u.charge, why: e.reason, what: `Account cost on ${label}: ${u.cost === null ? "not set" : formatMoney(u.cost)} to ${formatMoney(e.costCents)}` } })),
    };
  }
  const c = e.changes;
  const soldAt = c.soldOn === undefined ? {} : { soldAt: pastDay(c.soldOn) };
  const accounts = c.accounts === undefined ? {} : { accounts: c.accounts };
  const ok = await tx.transaction((t) =>
    ref.kind === "manual"
      ? updateManualSale(t, ref.id, { ...soldAt, ...accounts, ...(c.name === undefined ? {} : { customerName: c.name }), ...(c.amountCents === undefined ? {} : { amountCents: c.amountCents }), ...(c.profitCents === undefined ? {} : { profitCents: c.profitCents ?? 0, profitEntered: c.profitCents !== null }), ...(c.supplierId === undefined ? {} : { supplierId: c.supplierId }) }, null, userId)
      : updateBulkSale(t, ref.id, { ...soldAt, ...accounts, ...(c.name === undefined ? {} : { coachName: c.name }), ...(c.amountCents === undefined ? {} : { revenueCents: c.amountCents }), ...(c.profitCents == null ? {} : { profitCents: c.profitCents }) }, null, userId),
  );
  if (!ok) throw new ConnectorError("That sale can no longer be changed.");
  const before = Object.fromEntries(Object.keys(c).map((k) => [`before_${k}`, s.was![k as keyof Fields]]));
  const after = Object.fromEntries(Object.entries(c).map(([k, v]) => [`after_${k}`, v ?? null]));
  return {
    ids: [{ type: "sale", id: s.sale!.saleId }],
    orderIds: [],
    warnings: s.matches.length ? [`This is now the same day and amount as ${alike(s.matches)}.`] : [],
    audits: [{ action: `${type}.updated`, entityType: type, entityId: ref.id, metadata: { ...before, ...after, why: e.reason, what: `Corrected ${label}` } }],
  };
}

const FIELD: Record<keyof Fields, string> = { name: "Name", amountCents: "Amount", accounts: "Accounts", soldOn: "Date", profitCents: "Profit you entered", supplierId: "Supplier for the cost estimate" };

async function describe(_: unknown, e: SalesEntry, r: Run<S, SaleTotals>): Promise<string[]> {
  const s = r.subject;
  const warnings = r.saved.warnings.map((w) => `Warning: ${w}`);
  const profit = (t: SaleTotals) => {
    const p = t.sale?.profit as { contribution: string; accuracy: string } | null | undefined;
    return p ? `${p.contribution} (${p.accuracy})` : "not known";
  };
  if (e.action === "manual_sale" || e.action === "bulk_sale") {
    return [
      `New ${e.action === "bulk_sale" ? "bulk order" : "manual sale"}: ${e.name}, ${plural(e.accounts, "account")}, ${formatMoney(e.amountCents)}, sold on ${e.soldOn}.`,
      ...(s.supplier ? [`Cost is estimated from ${s.supplier.name} until accounts are assigned.`] : []),
      e.profitCents === null ? "No profit was given, so it is worked out from account costs." : `Profit you gave: ${formatMoney(e.profitCents)}. It is replaced by the real figure once account costs are known.`,
      ...(e.note ? [`Note: ${e.note}`] : []),
      `Contribution of this sale: ${profit(r.after)}.`,
      "It records a sale that already happened. It takes no payment, sends nothing, assigns no stock and makes no commission. Its source starts as unknown.",
      "It can be corrected here, or deleted in the shop admin.",
      ...warnings,
      ...moneyLines(r),
    ];
  }
  if (e.action === "account_cost") {
    return [
      `Set the cost of ${plural(s.units.length, "account")} on ${s.sale!.label} to ${formatMoney(e.costCents)} each. Before: ${s.units.map((u) => (u.cost === null ? "not set" : formatMoney(u.cost))).join(", ")}. Reason: ${e.reason}`,
      ...(s.units.some((u) => u.charge !== null) ? ["This includes a replacement account, so its replacement charge changes too."] : []),
      `Contribution of this sale: ${profit(r.before)}, then ${profit(r.after)}.`,
      "The sale's profit changes, and so does the cost of used accounts on the supplier finance page. The price, commission, stock, purchase orders and what you owe suppliers stay as they are.",
      "To undo it, set the old cost again.",
      ...moneyLines(r),
    ];
  }
  const show = (k: string, v: unknown) => (v === null ? "none" : k.endsWith("Cents") ? formatMoney(v as number) : k === "name" ? cleanName(String(v)) : k === "supplierId" ? "changed" : String(v));
  return [
    `Correct ${s.sale!.label}. Reason: ${e.reason}`,
    ...Object.entries(e.changes).map(([k, v]) => (k === "supplierId" ? `${FIELD[k]}: now ${s.supplier?.name ?? "none"}.` : `${FIELD[k as keyof Fields]}: ${show(k, s.was![k as keyof Fields])}, then ${show(k, v)}.`)),
    `Contribution of this sale: ${profit(r.before)}, then ${profit(r.after)}.`,
    "Nothing is sent and no money moves. To undo it, correct it back to the old values shown here.",
    ...warnings,
    ...moneyLines(r),
  ];
}

export const sales: Kind<SalesEntry, S, SaleTotals> = {
  needs: "sales",
  open,
  state: async (_, e, s) => ({ e, s }),
  // A new sale has no id until it is saved, and a preview's id is never the one saved. It is named by its fields instead.
  totals: async (tx, s, saved, e) => {
    const isNew = e.action === "manual_sale" || e.action === "bulk_sale";
    if (!isNew) return saleTotals(tx, e.ref, s.day);
    const t = await saleTotals(tx, saved ? parseSaleId(saved.ids[0].id) : null, s.day);
    return t;
  },
  apply,
  describe,
};

const NAME = z.string().max(200).transform((v) => v.replace(/[\p{C}\s]+/gu, " ").trim()).refine((v) => v.length > 0 && cleanName(v) === v, "Give a name, not an email or a phone number.");
const ACCOUNTS = z.number().int().min(1).max(500);
const DUP = z.boolean().default(false).describe("Only true when a duplicate warning was shown and the owner said this is a separate sale.");

export const SALES_TOOLS: Record<string, Tool> = {
  prepare_manual_sale: entry(
    "Prepare a record of one sale the owner made by hand and was already paid for. It takes no payment and sends nothing.",
    z.strictObject({ customer_name: NAME, amount: dollars, accounts: ACCOUNTS, sold_on: day, supplier_id: id.nullish().describe("Only to estimate the cost until an account is assigned."), profit: dollars.nullish().describe("Only when the owner gave one. Never work it out yourself."), note: words(1000), confirmedNotDuplicate: DUP }),
    (a) => ({ action: "manual_sale", name: a.customer_name, amountCents: cents(a.amount, "The amount"), accounts: a.accounts, soldOn: a.sold_on, supplierId: a.supplier_id ?? null, profitCents: a.profit == null ? null : signedCents(a.profit, "The profit"), note: a.note, confirmedNotDuplicate: a.confirmedNotDuplicate }),
  ),
  prepare_bulk_sale: entry(
    "Prepare a record of a bulk order the owner sold directly to a coach or partner outside a payment link. It takes no payment, sends nothing and makes no commission.",
    z.strictObject({ buyer_name: NAME, amount: dollars.describe("The whole order in US dollars."), accounts: z.number().int().min(1).max(500), sold_on: day, profit: dollars.nullish().describe("Only when the owner gave one. Never work it out yourself."), note: words(1000), confirmedNotDuplicate: DUP }),
    (a) => ({ action: "bulk_sale", name: a.buyer_name, amountCents: cents(a.amount, "The amount"), accounts: a.accounts, soldOn: a.sold_on, profitCents: a.profit == null ? null : signedCents(a.profit, "The profit"), note: a.note, confirmedNotDuplicate: a.confirmedNotDuplicate }),
  ),
  prepare_sale_correction: entry(
    "Prepare a correction of a manual sale or bulk order that was typed in wrongly. Give only the fields that change. Site orders and payment links are locked.",
    z.strictObject({ sale_id: saleId, name: NAME.optional(), amount: dollars.optional(), accounts: ACCOUNTS.optional(), sold_on: day.optional(), profit: dollars.optional().describe("The profit as entered by the owner."), supplier_id: id.optional().describe("Manual sales only."), reason }),
    (a) => {
      const changes: Partial<Fields> = { ...(a.name === undefined ? {} : { name: a.name }), ...(a.amount === undefined ? {} : { amountCents: cents(a.amount, "The amount") }), ...(a.accounts === undefined ? {} : { accounts: a.accounts }), ...(a.sold_on === undefined ? {} : { soldOn: a.sold_on }), ...(a.profit === undefined ? {} : { profitCents: signedCents(a.profit, "The profit") }), ...(a.supplier_id === undefined ? {} : { supplierId: a.supplier_id }) };
      if (!Object.keys(changes).length) throw new ConnectorError("Say what should change.");
      return { action: "sale_correction", ref: parseSaleId(a.sale_id), changes, reason: a.reason };
    },
  ),
  prepare_account_cost: entry(
    "Prepare a correction of what accounts on one sale cost the owner. Only accounts with stock assigned. It changes that sale's profit and nothing else. Take the ids from get_sale.",
    z.strictObject({ sale_id: saleId, account_ids: z.array(z.string().min(3).max(80)).min(1).max(100), cost_each: dollars, reason }),
    (a) => ({ action: "account_cost", ref: parseSaleId(a.sale_id), accountIds: [...new Set(a.account_ids)].sort(), costCents: cents(a.cost_each, "The cost"), reason: a.reason }),
  ),
};
