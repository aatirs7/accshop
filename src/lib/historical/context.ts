import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountSlots, bulkSales } from "@/lib/db/schema";
import type { OrderRef, UnitRef } from "./sheet";

const shopDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const counts = or(isNull(bulkSales.paymentStatus), eq(bulkSales.paymentStatus, "paid"));

/** Reads only. The database itself refuses a write in this transaction. */
const reading = <T>(fn: (tx: Pick<typeof db, "select">) => Promise<T>) => db.transaction(fn, { accessMode: "read only" });

/** Buyer names on bulk orders, with how many orders and units stand under each. No money. */
export const bulkBuyers = () =>
  reading(async (tx) => {
    const rows = await tx.select({ name: bulkSales.coachName, units: bulkSales.accounts }).from(bulkSales).where(counts);
    const by = new Map<string, { name: string; orders: number; units: number }>();
    for (const r of rows) {
      const b = by.get(r.name) ?? { name: r.name, orders: 0, units: 0 };
      by.set(r.name, { ...b, orders: b.orders + 1, units: b.units + r.units });
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

/** The orders under the chosen buyer names, and the units on them that already have a recorded handover. */
export const matchContext = (buyers: string[]): Promise<{ orders: OrderRef[]; units: UnitRef[] }> =>
  reading(async (tx) => {
    if (!buyers.length) return { orders: [], units: [] };
    const orders = await tx.select({ id: bulkSales.id, buyer: bulkSales.coachName, soldAt: bulkSales.soldAt, units: bulkSales.accounts }).from(bulkSales).where(and(counts, inArray(bulkSales.coachName, buyers))).orderBy(bulkSales.soldAt);
    const units = orders.length
      ? await tx.select({ id: accountSlots.id, orderId: accountSlots.bulkSaleId, at: accountSlots.deliveredAt }).from(accountSlots).where(and(inArray(accountSlots.bulkSaleId, orders.map((o) => o.id)), isNotNull(accountSlots.deliveredAt)))
      : [];
    return {
      orders: orders.map((o) => ({ id: o.id, buyer: o.buyer, soldDay: shopDay.format(o.soldAt), units: o.units })),
      units: units.map((u) => ({ id: u.id, orderId: u.orderId, handedOverDay: shopDay.format(u.at!) })),
    };
  });
