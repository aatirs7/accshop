import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  affiliateCommissions,
  affiliates,
  commissions,
  deliverables,
  emailCaptures,
  orders,
  partners,
  paymentMethod,
  payments,
} from "@/lib/db/schema";
import { adminEmails, env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { sendEmail } from "@/lib/email/resend";
import {
  AdminNotifyEmail,
  OrderConfirmationEmail,
} from "@/lib/email/templates";
import { audit } from "@/lib/audit";
import { etaText, orderWindow } from "@/lib/delivery-window";
import { statusLink } from "@/lib/orders/status-link";
import { sendPushToAdmins } from "@/lib/push/send";
import { AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS } from "@/lib/affiliates/constants";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type PaidInput = {
    method: (typeof paymentMethod.enumValues)[number];
    stripePaymentIntentId?: string;
    /** Receipt/confirmation number for any hand-confirmed rail. */
    zelleReference?: string;
    confirmedByUserId?: string;
    /** Card payments can land after an unpaid order expired; let those through. */
    allowCancelled?: boolean;
  };

/**
 * The records of an order becoming paid: the order, its payment, one account
 * row per unit, and whatever commission the shop's rules give. It tells
 * nobody. markOrderPaid below does that part once this has been saved.
 */
export async function settleOrderPaid(tx: Tx, orderId: string, opts: PaidInput) {
  const order = await tx.query.orders.findFirst({
    where: eq(orders.id, orderId),
    with: { product: true, user: true },
  });
  if (!order) throw new Error(`Order not found: ${orderId}`);
  if (order.paymentStatus === "paid") return { order, alreadyPaid: true };
  const from: ("pending" | "cancelled")[] = opts.allowCancelled ? ["pending", "cancelled"] : ["pending"];
  if (!(from as string[]).includes(order.paymentStatus)) {
    throw new Error(
      `Order ${order.orderCode} is ${order.paymentStatus}, cannot mark paid`,
    );
  }

  // Conditional flip: when the return page, webhook and sweep race, only the
  // caller that actually moves the row on continues. The rest are no-ops.
  const flipped = await tx
    .update(orders)
    .set({
      paymentStatus: "paid",
      paidAt: new Date(),
      stripePaymentIntentId: opts.stripePaymentIntentId ?? null,
      zelleReference: opts.zelleReference ?? null,
    })
    .where(and(eq(orders.id, orderId), inArray(orders.paymentStatus, from)))
    .returning({ id: orders.id });
  if (flipped.length === 0) return { order, alreadyPaid: true };

  await tx.insert(payments).values({
    orderId,
    method: opts.method,
    amountCents: order.totalCents,
    stripePaymentIntentId: opts.stripePaymentIntentId ?? null,
    zelleReference: opts.zelleReference ?? null,
    confirmedBy: opts.confirmedByUserId ?? null,
  });

  // One deliverable per account purchased, fulfillment tracks each
  // individually (supplier, cost, credentials, warranty claims).
  await tx.insert(deliverables).values(
    Array.from({ length: order.quantity }, () => ({
      orderId,
      status: "pending" as const,
    })),
  );

  // Referral commission: only for orders a partner referred (not their own
  // wholesale buys, which are already discounted). A partner buying at retail
  // with an affiliate's code is that affiliate's sale: the order keeps the
  // partner as its buyer, and one sale never pays two commissions.
  if (order.partnerId && order.source === "referral" && !order.affiliateId) {
    const partner = await tx.query.partners.findFirst({
      where: eq(partners.id, order.partnerId),
    });
    if (partner?.commissionRateBps) {
      await tx
        .insert(commissions)
        .values({
          partnerId: partner.id,
          orderId,
          amountCents: Math.round(
            (order.totalCents * partner.commissionRateBps) / 10_000,
          ),
        })
        .onConflictDoNothing();
    }
  }

  // Affiliate commission: a flat amount per account sold, starting as
  // pending until the owner approves it. Only active affiliates earn. One
  // commission per order (unique order_id), so a repeat call is a no-op.
  if (order.affiliateId) {
    const affiliate = await tx.query.affiliates.findFirst({
      where: eq(affiliates.id, order.affiliateId),
    });
    if (affiliate && affiliate.status === "active") {
      await tx
        .insert(affiliateCommissions)
        .values({
          affiliateId: affiliate.id,
          orderId,
          amountCents: AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS * order.quantity,
          status: "pending",
        })
        .onConflictDoNothing();
    }
  }

  // Burn the one-time email-capture discount now that the order is paid.
  if (order.discountCode) {
    await tx
      .update(emailCaptures)
      .set({ redeemedAt: new Date() })
      .where(eq(emailCaptures.discountCode, order.discountCode));
  }

  return { order, alreadyPaid: false };
}

/**
 * The single paid-transition for EVERY rail: the Stripe webhook and the
 * admin's manual confirmation (Zelle, PayPal, Venmo, Cash App) converge here
 * so downstream behavior (deliverables, commission, emails) is identical.
 * Idempotent: an already-paid order is a no-op.
 */
export async function markOrderPaid(
  orderId: string,
  opts: PaidInput,
): Promise<{ ok: boolean; alreadyPaid?: boolean }> {
  const result = await db.transaction((tx) => settleOrderPaid(tx, orderId, opts));

  if (result.alreadyPaid) return { ok: true, alreadyPaid: true };

  const { order } = result;
  await audit({
    actorUserId: opts.confirmedByUserId ?? null,
    action: `order.mark_paid_${opts.method}`,
    entityType: "order",
    entityId: orderId,
    metadata: { orderCode: order.orderCode, totalCents: order.totalCents },
  });

  const eta = orderWindow(order);
  const link = statusLink(order.orderCode);
  const item = `${order.quantity}× ${order.product.name}`;
  await sendEmail({
    kind: "order",
    once: `order-paid/${order.id}`,
    to: order.user.email,
    subject: `Payment received, order ${order.orderCode}`,
    react: OrderConfirmationEmail({
      orderCode: order.orderCode,
      item,
      totalFormatted: formatMoney(order.totalCents),
      estimate: eta && etaText(eta),
      statusUrl: link,
    }),
    text: `We received your payment of ${formatMoney(order.totalCents)} for ${item}. Order ${order.orderCode}.\n\nWe are preparing your order now.${eta ? ` Estimated delivery: ${etaText(eta)}. This is an estimate, not a guarantee.` : ""}\n\nCheck progress: ${link}\nQuestions? ${env.SUPPORT_EMAIL}`,
  });

  await Promise.all(
    adminEmails.map((to) =>
      sendEmail({
        kind: "team",
        to,
        subject: `Paid order: ${order.orderCode}, ${formatMoney(order.totalCents)}`,
        react: AdminNotifyEmail({
          heading: "New paid order",
          lines: [
            `${order.orderCode}, ${order.quantity}× ${order.product.name}`,
            `Total: ${formatMoney(order.totalCents)} via ${opts.method}`,
            `Customer: ${order.user.email}`,
          ],
          url: `${env.APP_URL}/admin/orders/${order.orderCode}`,
        }),
        text: `New paid order ${order.orderCode}: ${order.quantity}× ${order.product.name}, ${formatMoney(order.totalCents)} via ${opts.method}`,
      }),
    ),
  );

  await sendPushToAdmins({
    title: `Sale: ${formatMoney(order.totalCents)}`,
    body: `${order.orderCode}, ${order.quantity}× ${order.product.name} via ${opts.method}`,
    url: `/admin/orders/${order.orderCode}`,
  });

  return { ok: true };
}
