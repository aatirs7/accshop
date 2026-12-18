import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { deliverables, orders } from "@/lib/db/schema";
import { fulfilledDateToInstant, shopDateString } from "@/lib/orders/status";
import { perAccountWarranty } from "@/lib/inventory/slots";

export type FulfilledDateResult =
  | { ok: true; unchanged: boolean; orderCode: string; previous: Date | null }
  | { ok: false; error: string };

/**
 * The order-level fulfilled date.
 *
 * - Saving the day already shown (on New York time) changes nothing, so the
 *   exact stored moment and the warranty end stay put.
 * - Older orders (one date for the whole order) keep their behaviour: the
 *   date moves every account on the order.
 * - Newer orders keep a date per account. Here it only marks accounts that
 *   are not delivered yet; it never overwrites a date set on an account, and
 *   once the order is delivered the date is changed on each account instead.
 */
export async function applyFulfilledDate(
  db: Database,
  input: { orderId: string; day: string; now?: Date },
): Promise<FulfilledDateResult> {
  const now = input.now ?? new Date();
  const [order] = await db.select().from(orders).where(eq(orders.id, input.orderId));
  if (!order) return { ok: false, error: "Order not found." };
  if (order.paymentStatus !== "paid") return { ok: false, error: "Order isn't paid." };
  const deliveredAt = fulfilledDateToInstant(input.day, now);
  if (!deliveredAt) return { ok: false, error: "Pick a valid date that isn't in the future." };
  if (input.day < shopDateString(order.paidAt ?? order.createdAt)) {
    return { ok: false, error: "The fulfilled date can't be before the order was paid." };
  }
  const base = { orderCode: order.orderCode, previous: order.deliveredAt };
  if (order.deliveredAt && shopDateString(order.deliveredAt) === input.day) {
    return { ok: true, unchanged: true, ...base };
  }

  if (perAccountWarranty(order.createdAt)) {
    if (order.deliveredAt) {
      return {
        ok: false,
        error: "This order keeps a delivery date for each account. Change the date on each account below.",
      };
    }
    await db.transaction(async (tx) => {
      await tx
        .update(deliverables)
        .set({ status: "delivered", deliveredAt })
        .where(and(eq(deliverables.orderId, order.id), inArray(deliverables.status, ["pending", "ready"])));
      await tx.update(orders).set({ fulfillmentStatus: "delivered", deliveredAt }).where(eq(orders.id, order.id));
    });
    return { ok: true, unchanged: false, ...base };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(deliverables)
      .set({ status: "delivered", deliveredAt })
      .where(
        and(eq(deliverables.orderId, order.id), inArray(deliverables.status, ["pending", "ready", "delivered"])),
      );
    await tx.update(orders).set({ fulfillmentStatus: "delivered", deliveredAt }).where(eq(orders.id, order.id));
  });
  return { ok: true, unchanged: false, ...base };
}
