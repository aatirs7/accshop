import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { sendEmail } from "@/lib/email/resend";
import {
  AppPaymentInstructionsEmail,
  ZelleInstructionsEmail,
} from "@/lib/email/templates";
import { appRail, type AppRail } from "./app-rails";
import { createStripeCheckout } from "./stripe";
import { createBlitzCheckout } from "./blitz";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { and, eq, isNull, or } from "drizzle-orm";

export type PaymentMethod = "stripe" | "zelle" | "blitz" | AppRail;

export interface InitiateOrder {
  id: string;
  orderCode: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  productName: string;
  customerEmail: string;
  /** Card only: which try this is, after earlier ones failed to open a page. */
  attempt?: number;
}

/** The order was moved to another way to pay, or got another card page, meanwhile. */
export class OrderMovedError extends Error {}

interface PaymentProvider {
  id: PaymentMethod;
  /** Returns where to send the buyer next; may persist provider references. */
  initiate(order: InitiateOrder): Promise<{
    redirectUrl: string;
    checkoutSessionId?: string;
  }>;
}

/**
 * The rest of the app never imports Stripe (or any processor) directly,
 * adding a replacement rail is one new entry here.
 */
const providers: Record<PaymentMethod, PaymentProvider> = {
  stripe: {
    id: "stripe",
    initiate: (order) => createStripeCheckout(order),
  },
  zelle: {
    id: "zelle",
    async initiate(order) {
      const instructionsUrl = `${env.APP_URL}/checkout/zelle/${order.orderCode}`;
      // Instructions also go by email so they survive a closed tab.
      await sendEmail({
        kind: "order",
        to: order.customerEmail,
        subject: `Complete your order ${order.orderCode} via Zelle`,
        react: ZelleInstructionsEmail({
          orderCode: order.orderCode,
          totalFormatted: formatMoney(order.totalCents),
          recipientName: env.ZELLE_RECIPIENT_NAME,
          recipientHandle: env.ZELLE_RECIPIENT_HANDLE,
          instructionsUrl,
        }),
        text: `Send ${formatMoney(order.totalCents)} via Zelle to ${env.ZELLE_RECIPIENT_NAME} (${env.ZELLE_RECIPIENT_HANDLE}). Put order code ${order.orderCode} in the memo. Details: ${instructionsUrl}`,
      });
      return { redirectUrl: instructionsUrl };
    },
  },
  blitz: {
    id: "blitz",
    async initiate(order) {
      // Card checkout: the buyer pays on Blitz's page and comes back to
      // /checkout/blitz/[orderCode], where we check Blitz before trusting it.
      const { url, orderId } = await createBlitzCheckout(order);
      // One order keeps one card page, and none once the buyer chose an app.
      const [kept] = await db
        .update(orders)
        .set({ blitzOrderId: orderId })
        .where(and(eq(orders.id, order.id), eq(orders.paymentMethod, "blitz"), or(isNull(orders.blitzOrderId), eq(orders.blitzOrderId, orderId))))
        .returning({ id: orders.id });
      if (!kept) throw new OrderMovedError(order.orderCode);
      return { redirectUrl: url };
    },
  },
  ...appRailProviders(),
};

/**
 * PayPal / Venmo / Cash App all behave the same way: we hold the order, point
 * the buyer at the owner's payment link with the order code as the note, and
 * the admin confirms the money landed.
 */
function appRailProviders(): Record<AppRail, PaymentProvider> {
  const build = (id: AppRail): PaymentProvider => ({
    id,
    async initiate(order) {
      const rail = appRail(id);
      const instructionsUrl = `${env.APP_URL}/checkout/pay/${order.orderCode}`;
      // Instructions also go by email so they survive a closed tab. The
      // on-page instructions are the primary copy, so a mail hiccup must not
      // throw here: that would bubble up and cancel a perfectly good order.
      try {
        await sendEmail({
          kind: "order",
          once: `order-pay/${order.id}/${id}`,
          to: order.customerEmail,
          subject: `Complete your order ${order.orderCode} via ${rail.label}`,
          react: AppPaymentInstructionsEmail({
            orderCode: order.orderCode,
            totalFormatted: formatMoney(order.totalCents),
            methodLabel: rail.label,
            noteLabel: rail.noteLabel,
            payUrl: rail.payUrl,
            instructionsUrl,
          }),
          text: `Send ${formatMoney(order.totalCents)} with ${rail.label} (${rail.payUrl}). Put order code ${order.orderCode} in the ${rail.noteLabel}. Details: ${instructionsUrl}`,
        });
      } catch (err) {
        console.error(`App-rail instructions email failed for ${order.orderCode}`, err);
      }
      return { redirectUrl: instructionsUrl };
    },
  });
  return { paypal: build("paypal"), venmo: build("venmo"), cashapp: build("cashapp") };
}

export function getProvider(method: PaymentMethod): PaymentProvider {
  return providers[method];
}
