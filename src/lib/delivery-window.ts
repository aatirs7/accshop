import { and, desc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { deliverySettings, orders } from "@/lib/db/schema";
import { allOrderRows } from "@/lib/admin/orders-view";

/**
 * The one delivery estimate buyers see, on the product, at checkout, on the
 * confirmation and on tracking. The owner sets it. Stock, the queue and past
 * delivery times stay in the admin and are never shown to buyers.
 */
export type DeliveryWindow = { minDays: number; maxDays: number };
export type Delivery = DeliveryWindow & { accepting: boolean; capacity: number | null };

/** Covers the five latest deliveries on record when this was built (0.1 to 121 hours). */
export const DEFAULT_WINDOW: DeliveryWindow = { minDays: 1, maxDays: 5 };
const LOCK = 7_204_137;
const HELD_MS = 2 * 60 * 60 * 1000;

export function windowText({ minDays, maxDays }: DeliveryWindow): string {
  if (maxDays <= 1) return "within 1 day";
  if (minDays <= 0) return `within ${maxDays} days`;
  return minDays === maxDays ? `about ${maxDays} days` : `${minDays} to ${maxDays} days`;
}

/** The estimate an order was placed with. Older orders have none, and none is invented for them. */
export const orderWindow = (o: { etaMinDays: number | null; etaMaxDays: number | null }): DeliveryWindow | null =>
  o.etaMinDays === null || o.etaMaxDays === null ? null : { minDays: o.etaMinDays, maxDays: o.etaMaxDays };

export async function getDelivery(db: Pick<Database, "select">): Promise<Delivery> {
  const [row] = await db.select().from(deliverySettings).where(eq(deliverySettings.id, "main"));
  if (!row) return { ...DEFAULT_WINDOW, accepting: true, capacity: null };
  return { minDays: row.minDays, maxDays: row.maxDays, accepting: row.accepting, capacity: row.capacity };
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
export async function takePlace(tx: Database, quantity: number): Promise<DeliveryWindow | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
  if (!(await canTake(tx, quantity))) return null;
  const { minDays, maxDays } = await getDelivery(tx);
  return { minDays, maxDays };
}

/** Real delivery times of the latest paid site orders, for the owner only. */
export async function recentDeliveries(db: Pick<Database, "select">, limit = 10): Promise<{ n: number; medianDays: number; slowestDays: number } | null> {
  const rows = await db
    .select({ paidAt: orders.paidAt, deliveredAt: orders.deliveredAt })
    .from(orders)
    .where(and(eq(orders.paymentStatus, "paid"), isNotNull(orders.paidAt), isNotNull(orders.deliveredAt)))
    .orderBy(desc(orders.paidAt))
    .limit(limit);
  const days = rows.map((r) => (r.deliveredAt!.getTime() - r.paidAt!.getTime()) / 86_400_000).filter((d) => d >= 0).sort((a, b) => a - b);
  if (!days.length) return null;
  const round = (d: number) => Math.round(d * 10) / 10;
  return { n: days.length, medianDays: round(days[Math.floor((days.length - 1) / 2)]), slowestDays: round(days[days.length - 1]) };
}
