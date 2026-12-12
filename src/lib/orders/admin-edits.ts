import { and, desc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  affiliateCommissions,
  commissions,
  credentials,
  deliverables,
  orders,
  partners,
  payments,
  stockAccounts,
  warrantyClaims,
} from "@/lib/db/schema";
import { AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS } from "@/lib/affiliates/constants";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Result = { ok: true } | { ok: false; error: string };

/**
 * A commission already paid out pins the order: changing or removing it then
 * would quietly rewrite what a partner or affiliate was paid.
 */
export async function commissionPaidOut(tx: Tx | Database, orderId: string): Promise<boolean> {
  const [p, a] = await Promise.all([
    tx.query.commissions.findFirst({ where: eq(commissions.orderId, orderId) }),
    tx.query.affiliateCommissions.findFirst({
      where: eq(affiliateCommissions.orderId, orderId),
    }),
  ]);
  return p?.status === "paid" || a?.status === "paid";
}

/**
 * Remove an order and every row that points at it, inside the caller's
 * transaction. Its accounts (and their credentials) cascade. Inventory
 * accounts handed out on it stay marked used, since the buyer may still have
 * them; only their link to the order is cleared.
 */
export async function deleteOrderRows(tx: Tx, orderId: string) {
  await tx
    .update(stockAccounts)
    .set({ usedByDeliverableId: null })
    .where(
      inArray(
        stockAccounts.usedByDeliverableId,
        tx
          .select({ id: deliverables.id })
          .from(deliverables)
          .where(eq(deliverables.orderId, orderId)),
      ),
    );
  await tx.delete(warrantyClaims).where(eq(warrantyClaims.orderId, orderId));
  await tx.delete(affiliateCommissions).where(eq(affiliateCommissions.orderId, orderId));
  await tx.delete(commissions).where(eq(commissions.orderId, orderId));
  await tx.delete(payments).where(eq(payments.orderId, orderId));
  await tx.delete(orders).where(eq(orders.id, orderId));
}

/**
 * Correct a paid order's account count, amount and paid moment, keeping what
 * hangs off it in step: one account row per account (cost and fulfillment
 * read those), the payment record, and any unpaid commission.
 */
export async function applyOrderEdit(
  tx: Tx,
  orderId: string,
  next: { quantity: number; totalCents: number; paidAt: Date | null },
): Promise<Result> {
  const order = await tx.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order no longer exists." };
  if (order.paymentStatus !== "paid") {
    return { ok: false, error: "Only paid orders can be edited here." };
  }
  if (await commissionPaidOut(tx, orderId)) {
    return {
      ok: false,
      error: "A commission on this order was already paid out, so it can't be changed.",
    };
  }

  const delta = next.quantity - order.quantity;
  if (delta > 0) {
    await tx.insert(deliverables).values(
      Array.from({ length: delta }, () => ({ orderId, status: "pending" as const })),
    );
  } else if (delta < 0) {
    // Only accounts not sent yet can go: still pending, no login attached,
    // not an inventory account and not under a warranty claim.
    const removable = await tx
      .select({ id: deliverables.id })
      .from(deliverables)
      .where(
        and(
          eq(deliverables.orderId, orderId),
          eq(deliverables.status, "pending"),
          isNull(deliverables.replacesDeliverableId),
          notExists(
            tx.select({ x: sql`1` }).from(credentials).where(eq(credentials.deliverableId, deliverables.id)),
          ),
          notExists(
            tx.select({ x: sql`1` }).from(stockAccounts).where(eq(stockAccounts.usedByDeliverableId, deliverables.id)),
          ),
          notExists(
            tx.select({ x: sql`1` }).from(warrantyClaims).where(eq(warrantyClaims.deliverableId, deliverables.id)),
          ),
        ),
      )
      .orderBy(desc(deliverables.createdAt))
      .limit(-delta);
    if (removable.length < -delta) {
      const floor = order.quantity - removable.length;
      return {
        ok: false,
        error: `Some accounts on this order were already sent, so it can't go below ${floor}.`,
      };
    }
    await tx.delete(deliverables).where(inArray(deliverables.id, removable.map((r) => r.id)));
  }

  await tx
    .update(orders)
    .set({
      quantity: next.quantity,
      totalCents: next.totalCents,
      unitPriceCents: Math.round((next.totalCents + order.discountCents) / next.quantity),
      paidAt: next.paidAt,
    })
    .where(eq(orders.id, orderId));

  const paymentRows = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.orderId, orderId));
  if (paymentRows.length === 1) {
    await tx
      .update(payments)
      .set({ amountCents: next.totalCents })
      .where(eq(payments.id, paymentRows[0].id));
  }

  const partnerComm = await tx.query.commissions.findFirst({
    where: eq(commissions.orderId, orderId),
  });
  if (partnerComm && partnerComm.status !== "paid") {
    const partner = await tx.query.partners.findFirst({
      where: eq(partners.id, partnerComm.partnerId),
    });
    if (partner?.commissionRateBps) {
      await tx
        .update(commissions)
        .set({ amountCents: Math.round((next.totalCents * partner.commissionRateBps) / 10_000) })
        .where(eq(commissions.id, partnerComm.id));
    }
  }
  await tx
    .update(affiliateCommissions)
    .set({ amountCents: AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS * next.quantity })
    .where(
      and(
        eq(affiliateCommissions.orderId, orderId),
        inArray(affiliateCommissions.status, ["pending", "approved"]),
      ),
    );

  return { ok: true };
}
