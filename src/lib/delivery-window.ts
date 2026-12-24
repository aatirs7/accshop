import { and, desc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { deliverySettings, orders } from "@/lib/db/schema";
import { allOrderRows } from "@/lib/admin/orders-view";

/**
 * The one delivery estimate buyers see, on the product, at checkout, on the
 * confirmation and on tracking. The owner sets it. Stock, the queue and past
 * delivery times stay in the admin and are never shown to buyers.
 */
export type DeliveryWindow = { minDays: number; maxDays: number; /** Set when the promise is in hours. Orders promised in days keep their days. */ hours?: number | null };
export type Target = { targetMinHours: number; targetMaxHours: number };
export type Delivery = DeliveryWindow & Target & { hours: number; accepting: boolean; capacity: number | null };

/** The owner's rule since 2026-12-24: at most 24 hours from payment, usually 1 to 5. */
export const DEFAULT_HOURS = 24;
export const DEFAULT_TARGET: Target = { targetMinHours: 1, targetMaxHours: 5 };
/** The same promise in the older day columns, so older code reads something true. */
export const hoursWindow = (hours: number): DeliveryWindow & { hours: number } => ({ minDays: 0, maxDays: Math.ceil(hours / 24), hours });
const LOCK = 7_204_137;
const HELD_MS = 2 * 60 * 60 * 1000;

const inHours = (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`;

export function windowText({ minDays, maxDays, hours }: DeliveryWindow): string {
  if (hours) return `within ${inHours(hours)}`;
  if (maxDays <= 1) return "within 1 day";
  if (minDays <= 0) return `within ${maxDays} days`;
  return minDays === maxDays ? `about ${maxDays} days` : `${minDays} to ${maxDays} days`;
}

/** The estimate as buyers read it after "Estimated delivery:". */
export const etaText = (w: DeliveryWindow): string => (w.hours ? `${windowText(w)} of payment` : `${windowText(w)} after payment`);

/** "1 to 5 hours". A target, so it is always shown as one. */
export const targetText = ({ targetMinHours: a, targetMaxHours: b }: Target): string => (a >= b ? `about ${inHours(b)}` : `${a} to ${b} hours`);

type Promised = { etaMinDays: number | null; etaMaxDays: number | null; etaHours: number | null };

/** The estimate an order was placed with, never today's setting. Older orders have none, and none is invented for them. */
export const orderWindow = (o: Promised): DeliveryWindow | null =>
  o.etaMinDays === null || o.etaMaxDays === null ? null : { minDays: o.etaMinDays, maxDays: o.etaMaxDays, hours: o.etaHours };

/** When a paid order is due by its own promise. Null when it was never given one. */
export function dueAt(o: Promised & { paidAt: Date | null }): Date | null {
  const w = orderWindow(o);
  return w && o.paidAt ? new Date(o.paidAt.getTime() + (w.hours ?? w.maxDays * 24) * 3_600_000) : null;
}

export async function getDelivery(db: Pick<Database, "select">): Promise<Delivery> {
  const [row] = await db.select().from(deliverySettings).where(eq(deliverySettings.id, "main"));
  if (!row) return { ...hoursWindow(DEFAULT_HOURS), ...DEFAULT_TARGET, accepting: true, capacity: null };
  return { ...hoursWindow(row.maxHours), targetMinHours: row.targetMinHours, targetMaxHours: row.targetMaxHours, accepting: row.accepting, capacity: row.capacity };
}

/** Units paid for and not delivered, on every kind of order. */
export async function unitsWaiting(db: Database): Promise<number> {
  return (await allOrderRows(db)).filter((r) => r.group === "paid" || r.group === "review").reduce((t, r) => t + (r.type === "site" && r.group === "review" ? 0 : (r.outstanding ?? 0)), 0);
}

/** Unpaid orders hold a place too: card checkouts for two hours, app payments until they are confirmed or expire. So buyers at the same moment can't pass the limit together. */
async function unitsHeld(db: Pick<Database, "select">): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${orders.quantity}), 0)` })
    .from(orders)
    .where(and(eq(orders.paymentStatus, "pending"), or(inArray(orders.paymentMethod, ["zelle", "paypal", "venmo", "cashapp"]), gte(orders.createdAt, new Date(Date.now() - HELD_MS)))));
  return Number(r.n);
}

/** Whether `quantity` more units can still be promised inside the window. */
export async function canTake(db: Database, quantity: number): Promise<boolean> {
  const d = await getDelivery(db);
  if (!d.accepting) return false;
  if (d.capacity === null) return true;
  return (await unitsWaiting(db)) + (await unitsHeld(db)) + quantity <= d.capacity;
}

/**
 * The same check inside checkout's own transaction, one buyer at a time.
 * Returns the estimate to save on the order, or null when it can't be taken.
 */
export async function takePlace(tx: Database, quantity: number): Promise<ReturnType<typeof hoursWindow> | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
  if (!(await canTake(tx, quantity))) return null;
  return hoursWindow((await getDelivery(tx)).hours);
}

/** Real delivery times of the latest paid site orders, for the owner only. */
export async function recentDeliveries(db: Pick<Database, "select">, limit = 10): Promise<{ n: number; medianHours: number; slowestHours: number } | null> {
  const rows = await db
    .select({ paidAt: orders.paidAt, deliveredAt: orders.deliveredAt })
    .from(orders)
    .where(and(eq(orders.paymentStatus, "paid"), isNotNull(orders.paidAt), isNotNull(orders.deliveredAt)))
    .orderBy(desc(orders.paidAt))
    .limit(limit);
  const hours = rows.map((r) => (r.deliveredAt!.getTime() - r.paidAt!.getTime()) / 3_600_000).filter((d) => d >= 0).sort((a, b) => a - b);
  if (!hours.length) return null;
  const round = (d: number) => Math.round(d * 10) / 10;
  return { n: hours.length, medianHours: round(hours[Math.floor((hours.length - 1) / 2)]), slowestHours: round(hours[hours.length - 1]) };
}
