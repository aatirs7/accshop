import { and, eq, inArray, sql } from "drizzle-orm";
import { overviewMoney } from "@/lib/admin/dashboard";
import { shopDays } from "@/lib/admin/metrics-range";
import type { Database } from "@/lib/db";
import { bulkPaymentLinks, bulkSales, manualOrders, orders, users } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { NEW_ORDERS_FROM } from "@/lib/finance/reports";
import { shopDateString } from "@/lib/orders/status";
import type { Db } from "@/lib/purchasing/store";
import type { SaleRef } from "@/lib/sources/store";
import { ConnectorError } from "./kit";
import { accountsOf, cleanName, profitOf } from "./records";

/**
 * One sale, held for the length of a change. Every other change to it waits,
 * so what the owner was shown is what is saved.
 */
export type HeldSale = {
  ref: SaleRef;
  saleId: string;
  /** A name or an order code, never an email. */
  label: string;
  day: string;
  amountCents: number;
  accounts: number | null;
  /** From before each order was calculated from its accounts. */
  older: boolean;
  /** Site orders and payment links: what the payment says. Null on sales typed in by hand. */
  payment: string | null;
  partnerId: string | null;
  /** The whole row, for working out whether anything changed. It is hashed and never shown. */
  row: unknown;
};

export const saleIdOf = (ref: SaleRef) => `${ref.kind === "order" ? "site" : ref.kind}:${ref.id}`;
/** The shop's own readers take a database. Inside a change they must see that change, so they get its transaction. */
export const asDb = (tx: Db) => tx as Database;
const NOT_FOUND = "Sale not found. Use list_sales to get its id.";

export async function holdSale(tx: Db, ref: SaleRef): Promise<HeldSale> {
  const base = { ref, saleId: saleIdOf(ref) };
  if (ref.kind === "order") {
    const [row] = await tx.select().from(orders).where(eq(orders.id, ref.id)).for("update");
    if (!row) throw new ConnectorError(NOT_FOUND);
    const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, row.userId));
    const at = row.paidAt ?? row.createdAt;
    return { ...base, label: `${row.orderCode} (${cleanName(u?.name)})`, day: shopDateString(at), amountCents: row.totalCents, accounts: row.quantity, older: row.createdAt < NEW_ORDERS_FROM, payment: row.paymentStatus, partnerId: null, row };
  }
  if (ref.kind === "manual") {
    const [row] = await tx.select().from(manualOrders).where(eq(manualOrders.id, ref.id)).for("update");
    if (!row) throw new ConnectorError(NOT_FOUND);
    return { ...base, label: `the manual sale to ${cleanName(row.customerName)}`, day: shopDateString(row.soldAt), amountCents: row.amountCents, accounts: row.accounts, older: row.createdAt < NEW_ORDERS_FROM, payment: null, partnerId: null, row };
  }
  const [row] = await tx.select().from(bulkSales).where(eq(bulkSales.id, ref.id)).for("update");
  if (!row) throw new ConnectorError(NOT_FOUND);
  const [link] = await tx.select({ code: bulkPaymentLinks.orderCode, partnerId: bulkPaymentLinks.partnerId }).from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, ref.id));
  return { ...base, label: `${link ? `${link.code}, ` : "the bulk order for "}${cleanName(row.coachName)}`, day: shopDateString(row.soldAt), amountCents: row.revenueCents, accounts: row.accounts, older: row.createdAt < NEW_ORDERS_FROM, payment: row.paymentStatus, partnerId: link?.partnerId ?? null, row };
}

type Money = { revenue: string; contribution: string };
export type SaleTotals = { sale: Record<string, unknown> | null; month: Money & { month: string }; all_sales: Money };

const monthOf = (day: string) => {
  const [y, m] = day.split("-").map(Number);
  return shopDays(`${day.slice(0, 7)}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10));
};
/** The sale and the Overview's own totals, as they stand inside this change. */
export async function saleTotals(tx: Db, ref: SaleRef | null, day: string): Promise<SaleTotals> {
  const [month, all] = await overviewMoney(asDb(tx), [monthOf(day), {}]);
  const money = (p: typeof all): Money => ({ revenue: formatMoney(p.revenueCents), contribution: formatMoney(p.contributionCents) });
  let sale: SaleTotals["sale"] = null;
  if (ref) {
    const s = await holdSale(tx, ref);
    // Without ids: accounts set up by this very change get new ones each time it is worked out.
    const accounts = (await accountsOf(asDb(tx), ref)).map((a) => ({ ...a, account_id: undefined }));
    sale = { sale: s.label, date: s.day, amount: formatMoney(s.amountCents), accounts: s.accounts, ...(s.payment ? { payment: s.payment } : {}), profit: await profitOf(asDb(tx), ref), each_account: accounts };
  }
  return { sale, month: { month: day.slice(0, 7), ...money(month) }, all_sales: money(all) };
}
export const moneyLines = (r: { before: SaleTotals; after: SaleTotals }): string[] => {
  const line = (word: string, t: SaleTotals) => `${word}: ${t.month.month} revenue ${t.month.revenue}, contribution ${t.month.contribution}. All sales: revenue ${t.all_sales.revenue}, contribution ${t.all_sales.contribution}.`;
  return [line("Before", r.before), line("After", r.after)];
};

/** One change to the list of sales at a time, so the same sale prepared twice is seen the second time. */
export const holdSalesList = (tx: Db) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('accshopp:connector:sales'))`);

/** Sales already recorded on that day for exactly that amount, of any kind. */
export async function sameDayAndAmount(tx: Db, day: string, cents: number, except?: string): Promise<{ sale_id: string; sale: string; amount: string; date: string }[]> {
  const [site, manual, bulk] = [
    await tx.select({ id: orders.id, code: orders.orderCode, name: users.name, at: orders.paidAt }).from(orders).innerJoin(users, eq(users.id, orders.userId)).where(and(eq(orders.totalCents, cents), eq(orders.paymentStatus, "paid"))),
    await tx.select({ id: manualOrders.id, name: manualOrders.customerName, at: manualOrders.soldAt }).from(manualOrders).where(eq(manualOrders.amountCents, cents)),
    await tx.select({ id: bulkSales.id, name: bulkSales.coachName, at: bulkSales.soldAt }).from(bulkSales).where(and(eq(bulkSales.revenueCents, cents), sql`(${bulkSales.paymentStatus} is null or ${inArray(bulkSales.paymentStatus, ["paid", "review"])})`)),
  ];
  return [
    ...site.map((r) => ({ id: `site:${r.id}`, name: `${r.code} (${cleanName(r.name)})`, at: r.at })),
    ...manual.map((r) => ({ id: `manual:${r.id}`, name: cleanName(r.name), at: r.at })),
    ...bulk.map((r) => ({ id: `bulk:${r.id}`, name: cleanName(r.name), at: r.at })),
  ]
    .filter((r) => r.at && shopDateString(r.at) === day && r.id !== except)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((r) => ({ sale_id: r.id, sale: r.name, amount: formatMoney(cents), date: day }));
}
