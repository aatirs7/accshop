import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { bulkSales, manualOrders } from "@/lib/db/schema";
import { changeSource, insertChosenSource, type SourceChoice } from "@/lib/sources/store";

/**
 * Sales typed in by hand: manual orders and bulk orders. The admin forms and
 * the owner's assistant connection both save through here. Values are checked
 * by the caller; nothing here emails anyone, moves money or makes a commission.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The chosen day as a UTC timestamp, so it sorts and filters the same whatever time zone the server runs in. */
export function saleDay(day: string): Date | null {
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d, 12));
  return Number.isNaN(at.getTime()) ? null : at;
}

export type ManualSale = Pick<typeof manualOrders.$inferInsert, "customerName" | "amountCents" | "profitCents" | "profitEntered" | "accounts" | "supplierId" | "soldAt" | "notes">;
export type BulkSale = Pick<typeof bulkSales.$inferInsert, "coachName" | "accounts" | "revenueCents" | "profitCents" | "soldAt" | "notes">;

export async function insertManualSale(tx: Tx, values: ManualSale, source: SourceChoice | null, userId: string): Promise<string> {
  const [made] = await tx.insert(manualOrders).values({ ...values, createdBy: userId }).returning({ id: manualOrders.id });
  await insertChosenSource(tx, { kind: "manual", id: made.id }, source, userId);
  return made.id;
}

/** Fields left out stay as they are. False when the entry is gone. */
export async function updateManualSale(tx: Tx, id: string, values: Partial<ManualSale>, source: SourceChoice | null, userId: string): Promise<boolean> {
  const [row] = await tx.update(manualOrders).set(values).where(eq(manualOrders.id, id)).returning({ id: manualOrders.id });
  if (row && source) await changeSource(tx, { kind: "manual", id }, source, userId);
  return Boolean(row);
}

export async function insertBulkSale(tx: Tx, values: BulkSale, source: SourceChoice | null, userId: string): Promise<string> {
  const [made] = await tx.insert(bulkSales).values({ ...values, createdBy: userId }).returning({ id: bulkSales.id });
  await insertChosenSource(tx, { kind: "bulk", id: made.id }, source, userId);
  return made.id;
}

/** Never touches an order made from a payment link: its accounts, total and date are locked. */
export async function updateBulkSale(tx: Tx, id: string, values: Partial<BulkSale>, source: SourceChoice | null, userId: string): Promise<boolean> {
  const [row] = await tx.update(bulkSales).set(values).where(and(eq(bulkSales.id, id), isNull(bulkSales.paymentStatus))).returning({ id: bulkSales.id });
  if (row && source) await changeSource(tx, { kind: "bulk", id }, source, userId);
  return Boolean(row);
}
