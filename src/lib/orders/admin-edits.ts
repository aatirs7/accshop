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

/** Reason written on commissions reversed because the admin removed their order. */
export const REMOVED_REASON = "Order removed by admin";

/**
 * Take a paid (or refunded) site order off the books without destroying it.
 * It is marked cancelled, which drops it from revenue, profit, order counts
 * and the Orders list and puts it on the Failed / incomplete page under
 * "Removed orders", where it can be restored. Its payment record, accounts,
 * logins, claims and history all stay. `paidAt` is kept: that is what tells a
 * removed order apart from a checkout that was never paid. Unpaid commissions
 * on it are reversed so no partner or affiliate is owed for it.
 */
export async function removeOrder(tx: Tx, orderId: string): Promise<Result & { from?: "paid" | "refunded" }> {
  const order = await tx.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order no longer exists." };
  if (order.paymentStatus !== "paid" && order.paymentStatus !== "refunded") {
    return { ok: false, error: "Only paid orders can be removed or moved here." };
  }
  if (await commissionPaidOut(tx, orderId)) {
    return {
      ok: false,
      error: "A commission on this order was already paid out, so it can't be removed.",
    };
  }
  const from = order.paymentStatus;
  const flipped = await tx
    .update(orders)
    .set({ paymentStatus: "cancelled", paidAt: order.paidAt ?? order.createdAt })
    .where(and(eq(orders.id, orderId), eq(orders.paymentStatus, from)))
    .returning({ id: orders.id });
  if (!flipped.length) return { ok: false, error: "This order just changed. Reload and try again." };
  const now = new Date();
  await tx
    .update(affiliateCommissions)
    .set({ status: "reversed", reversedAt: now, reversalReason: REMOVED_REASON })
    .where(
      and(
        eq(affiliateCommissions.orderId, orderId),
        inArray(affiliateCommissions.status, ["pending", "approved", "accrued"]),
      ),
    );
  await tx
    .update(commissions)
    .set({ status: "reversed" })
    .where(and(eq(commissions.orderId, orderId), inArray(commissions.status, ["pending", "approved", "accrued"])));
  return { ok: true, from };
}

/**
 * Put a removed order back as it was (paid or refunded), with the
 * commissions the removal reversed reopened. Only orders that were paid when
 * removed qualify: an abandoned checkout has no paidAt and stays where it is.
 */
export async function restoreOrder(tx: Tx, orderId: string, to: "paid" | "refunded"): Promise<Result> {
  const order = await tx.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order no longer exists." };
  if (order.paymentStatus !== "cancelled" || !order.paidAt) {
    return { ok: false, error: "Only an order you removed can be restored." };
  }
  await tx.update(orders).set({ paymentStatus: to }).where(eq(orders.id, orderId));
  if (to === "paid") {
    await tx
      .update(affiliateCommissions)
      .set({ status: "pending", reversedAt: null, reversalReason: null, approvedAt: null })
      .where(
        and(
          eq(affiliateCommissions.orderId, orderId),
          eq(affiliateCommissions.status, "reversed"),
          eq(affiliateCommissions.reversalReason, REMOVED_REASON),
        ),
      );
    await tx
      .update(commissions)
      .set({ status: "accrued" })
      .where(and(eq(commissions.orderId, orderId), eq(commissions.status, "reversed")));
  }
  return { ok: true };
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
