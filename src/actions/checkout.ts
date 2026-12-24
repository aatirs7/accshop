"use server";

import { resolveCredit } from "@/lib/orders/credit";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AFF_COOKIE, cleanAffCode } from "@/lib/affiliate-ref";
import { PARTNER_COOKIE, cleanPartnerRef } from "@/lib/partner-ref";
import { heardFrom } from "@/lib/sources/constants";
import { SRC_COOKIE } from "@/lib/sources/touch";
import { insertSourceSafely, sourceAtCheckout } from "@/lib/sources/store";
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  orders,
  productVariants,
  products,
  users,
} from "@/lib/db/schema";
import { auth } from "@/lib/auth";
import { resolveUnitPrice } from "@/lib/pricing";
import { generateOrderCode } from "@/lib/orders/code";
import { getProvider, OrderMovedError } from "@/lib/payments/provider";
import { checkoutRails, isAppRail, type AppRail } from "@/lib/payments/app-rails";
import { cardAttempt, cardNotOpened, heldOrder, isHeld, type HeldOrder } from "@/lib/orders/card-fallback";
import { blitzLive } from "@/lib/payments/blitz";
import { takePlace } from "@/lib/delivery-window";
import { audit } from "@/lib/audit";
import { formatMoney } from "@/lib/format";
import { sendPushToAdmins } from "@/lib/push/send";
import { activePromoCodes } from "@/lib/promo-status";

const checkoutSchema = z.object({
  productSlug: z.string().min(1),
  quantity: z.coerce.number().int().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  method: z.enum(["paypal", "venmo", "cashapp", "blitz"]).catch("paypal"),
  ref: z.string().optional(),
  variantId: z.string().optional(),
  referralCode: z.string().trim().optional(),
  promoCode: z.string().trim().optional(),
  agreeTerms: z.literal("on"),
});

export type CheckoutResult = {
  ok: false;
  error: string;
  /** Set when no more orders can be promised right now. Nothing was saved. */
  full?: boolean;
  /** Set when the order is saved and only the card page failed to open. */
  held?: HeldOrder;
};

const CARD_CLOSED = "The card page isn't opening right now. Your order is saved and nothing was charged.";
const CARD_PAUSED = "Card payments are paused right now. Nothing was charged.";
const ALREADY_OPEN = "This order is already open somewhere else. Finish there, or start a new order.";

export async function startCheckout(
  _prev: CheckoutResult | null,
  formData: FormData,
): Promise<CheckoutResult> {
  const parsed = checkoutSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const agreeIssue = parsed.error.issues.some(
      (i) => i.path[0] === "agreeTerms",
    );
    return {
      ok: false,
      error: agreeIssue
        ? "Please agree to the Terms, Privacy Policy, and Refund/Replacement Policy to continue."
        : "Please check your email and quantity.",
    };
  }
  const {
    productSlug,
    quantity,
    ref,
    variantId,
    referralCode,
    promoCode,
  } = parsed.data;

  // When card checkout (Blitz) is switched on it replaces the app rails
  // entirely; the server decides, whatever the form sent. Otherwise the buyer
  // pays from their own app and we confirm it by hand, and a rail with no
  // payment link set isn't orderable.
  const card = await blitzLive();
  const asked = parsed.data.method;
  const method = card ? ("blitz" as const) : asked === "blitz" ? null : asked;
  // The page was open from before the card was switched off.
  if (!method) return { ok: false, error: `${CARD_PAUSED} Reload this page to pay with PayPal or Venmo.` };
  if (method !== "blitz" && !checkoutRails().some((r) => r.id === method)) {
    return {
      ok: false,
      error:
        "That payment option isn't available right now. Please pick another one or contact support to order.",
    };
  }

  const product = await db.query.products.findFirst({
    where: and(eq(products.slug, productSlug), eq(products.active, true)),
  });
  if (!product) return { ok: false, error: "This product is no longer available." };

  // Customers don't sign in — we upsert a lightweight user by email so orders
  // and referral attribution have something to hang on to.
  const session = await auth();
  let userId: string;
  let email: string;
  if (session?.user) {
    userId = session.user.id;
    email = session.user.email!;
  } else {
    email = parsed.data.email;
    const existing = await db.query.users.findFirst({
      where: eq(users.email, email),
    });
    if (existing) {
      userId = existing.id;
    } else {
      const [created] = await db.insert(users).values({ email }).returning();
      userId = created.id;
    }
  }

  const price = await resolveUnitPrice(userId, product.id, quantity);

  // A code typed at checkout wins when it can be credited; otherwise the
  // affiliate link the buyer arrived through, so a typo costs nobody their sale.
  const typedCode = (referralCode ?? "").trim().toUpperCase();
  const jar = await cookies();
  const linkCode = cleanAffCode(jar.get(AFF_COOKIE)?.value);
  const { source, partnerId, affiliateId, attributedCode } = await resolveCredit(db, {
    price,
    buyerUserId: userId,
    code: typedCode,
    linkCode,
    // The partner link the buyer came through, kept in a cookie because the shop pages drop ?ref=.
    refPartnerId: cleanPartnerRef(ref) ?? cleanPartnerRef(jar.get(PARTNER_COOKIE)?.value),
  });

  // Variant price delta (e.g. "Enable TikTok Shop" +$50).
  let variant: { id: string; label: string; priceDeltaCents: number } | null =
    null;
  if (variantId) {
    const v = await db.query.productVariants.findFirst({
      where: and(
        eq(productVariants.id, variantId),
        eq(productVariants.productId, product.id),
      ),
    });
    if (v) variant = { id: v.id, label: v.label, priceDeltaCents: v.priceDeltaCents };
  }
  const unitPriceCents = price.unitPriceCents + (variant?.priceDeltaCents ?? 0);
  const subtotalCents = unitPriceCents * quantity;

  const promoInput = (promoCode ?? "").trim().toUpperCase();
  // Codes switched off in admin no longer apply.
  const promoValue = promoInput ? (await activePromoCodes())[promoInput] : undefined;
  const discountCents = promoValue
    ? Math.min(promoValue, subtotalCents - 100)
    : 0;
  const appliedPromoCode = discountCents > 0 ? promoInput : null;
  const totalCents = subtotalCents - discountCents;

  // Where the sale came from, for reporting only: it reads the credit decided
  // above and changes nothing about it. The form fills in a code that came
  // from a link, so a code only counts as typed when it isn't that one.
  const saleSource = await sourceAtCheckout(db, {
    cookie: jar.get(SRC_COOKIE)?.value,
    referred: source === "referral",
    codeTyped: Boolean(typedCode) && typedCode === attributedCode && typedCode !== linkCode,
    partnerPrice: price.wholesale,
    // Optional, and for reports only. Read outside the form check above, so it
    // can never stop a purchase: anything off the list is no answer. A partner
    // buying for themselves is never asked.
    heard: price.source === "partner" ? null : heardFrom(formData.get("heardFrom")),
  });

  // Pressing Buy again after the card page failed goes on with the same order.
  const same = <T,>(col: Parameters<typeof isNull>[0], v: T | null) => (v === null ? isNull(col) : eq(col as never, v as never));
  const reused =
    method === "blitz"
      ? await db.query.orders.findFirst({
          where: and(
            isHeld,
            eq(orders.userId, userId),
            eq(orders.productId, product.id),
            eq(orders.quantity, quantity),
            eq(orders.totalCents, totalCents),
            eq(orders.source, source),
            same(orders.variantId, variant?.id ?? null),
            same(orders.partnerId, partnerId),
            same(orders.affiliateId, affiliateId),
            same(orders.referralCode, attributedCode),
            same(orders.discountCode, appliedPromoCode),
            gte(orders.createdAt, new Date(Date.now() - 2 * 60 * 60 * 1000)),
          ),
          orderBy: desc(orders.createdAt),
        })
      : undefined;

  let order: typeof orders.$inferSelect | null | undefined = reused;
  for (let attempt = 0; !order && attempt < 3; attempt++) {
    try {
      order = await db.transaction(async (tx) => {
        const eta = await takePlace(tx as never, quantity);
        if (!eta) return null;
        const [made] = await tx
          .insert(orders)
          .values({
            orderCode: generateOrderCode(),
            userId,
            partnerId,
            affiliateId,
            referralCode: attributedCode,
            productId: product.id,
            quantity,
            unitPriceCents,
            variantId: variant?.id ?? null,
            variantLabel: variant?.label ?? null,
            discountCode: appliedPromoCode,
            discountCents,
            totalCents,
            paymentMethod: method,
            etaMinDays: eta.minDays,
            etaMaxDays: eta.maxDays,
            etaHours: eta.hours,
            source,
          })
          .returning();
        await insertSourceSafely(tx, { kind: "order", id: made.id }, saleSource, null);
        return made;
      });
      if (!order) return { ok: false, full: true, error: "We can't promise a delivery time for this order right now, so we haven't taken it. Nothing was charged." };
      break;
    } catch (err) {
      if (attempt === 2) throw err; // order-code collision is ~1e-9; retry twice
    }
  }
  if (!order) return { ok: false, error: "Could not create your order. Please try again." };

  if (!reused) {
    await audit({
      actorUserId: userId,
      action: "order.created",
      entityType: "order",
      entityId: order.id,
      metadata: {
        orderCode: order.orderCode,
        quantity,
        totalCents,
        variant: variant?.label ?? null,
        method,
        referralCode: attributedCode,
        promoCode: appliedPromoCode,
        discountCents,
      },
    });

    // Fires as soon as checkout starts (this site has no separate cart step),
    // so the admin sees purchase intent even if the buyer doesn't finish paying.
    await sendPushToAdmins({
      title: "New checkout started",
      body: `${quantity}× ${product.name}, ${formatMoney(totalCents)}`,
      url: `/admin/orders/${order.orderCode}`,
    });
  }

  let redirectUrl: string;
  try {
    const initiated = await getProvider(method).initiate({
      id: order.id,
      orderCode: order.orderCode,
      quantity,
      unitPriceCents,
      totalCents,
      productName: variant ? `${product.name} (${variant.label})` : product.name,
      customerEmail: email,
      attempt: reused ? await cardAttempt(order.id) : undefined,
    });
    redirectUrl = initiated.redirectUrl;
    if (initiated.checkoutSessionId) {
      await db
        .update(orders)
        .set({ stripeCheckoutSessionId: initiated.checkoutSessionId })
        .where(eq(orders.id, order.id));
    }
  } catch (err) {
    if (err instanceof OrderMovedError) return { ok: false, error: ALREADY_OPEN };
    console.error("Payment initiation failed", err);
    if (method === "blitz") {
      await cardNotOpened(order, err);
      return { ok: false, error: CARD_CLOSED, held: heldOrder(order, card) };
    }
    await db
      .update(orders)
      .set({ paymentStatus: "cancelled" })
      .where(eq(orders.id, order.id));
    return { ok: false, error: "We couldn't start your order. Please try again." };
  }

  redirect(redirectUrl);
}

/**
 * Goes on with an order whose card page did not open: the same order, so a
 * retry never makes a second one. The code is the key to it, as on the page
 * with the payment instructions.
 */
export async function continueOrder(
  _prev: CheckoutResult | null,
  formData: FormData,
): Promise<CheckoutResult> {
  const orderCode = String(formData.get("orderCode") ?? "").trim().toUpperCase().slice(0, 40);
  const choice = String(formData.get("choice") ?? "");
  const order = orderCode
    ? await db.query.orders.findFirst({ where: eq(orders.orderCode, orderCode), with: { product: true, user: true } })
    : undefined;
  const gone: CheckoutResult = { ok: false, error: "This order can't be continued. Please start a new one." };
  if (!order) return gone;
  // Already moved to an app in another tab: show those instructions again.
  if (order.paymentStatus === "pending" && isAppRail(order.paymentMethod)) redirect(`/checkout/pay/${order.orderCode}`);
  if (order.paymentStatus !== "pending" || order.paymentMethod !== "blitz") return gone;

  // A card page exists: a second one, or an app, could take the money twice.
  if (order.blitzOrderId) return { ok: false, error: ALREADY_OPEN };

  const card = await blitzLive();
  if (choice === "blitz" && !card) return { ok: false, error: `${CARD_PAUSED} Your order is saved, so you can pay for it another way.`, held: heldOrder(order, card) };
  if (choice !== "blitz") {
    if (!checkoutRails().some((r) => r.id === choice)) return { ok: false, error: "Please pick a way to pay.", held: heldOrder(order, card) };
    // Only while no card page exists, so one order can never be paid twice.
    const [moved] = await db
      .update(orders)
      .set({ paymentMethod: choice as AppRail })
      .where(and(eq(orders.id, order.id), isHeld))
      .returning({ id: orders.id });
    if (!moved) return { ok: false, error: ALREADY_OPEN };
    await audit({
      actorUserId: order.userId,
      action: "order.payment_method_changed",
      entityType: "order",
      entityId: order.id,
      metadata: { orderCode: order.orderCode, from: "blitz", to: choice, by: "buyer" },
    });
  }

  let redirectUrl: string;
  try {
    redirectUrl = (
      await getProvider(choice === "blitz" ? "blitz" : (choice as AppRail)).initiate({
        id: order.id,
        orderCode: order.orderCode,
        quantity: order.quantity,
        unitPriceCents: order.unitPriceCents,
        totalCents: order.totalCents,
        productName: order.variantLabel ? `${order.product.name} (${order.variantLabel})` : order.product.name,
        customerEmail: order.user.email,
        attempt: choice === "blitz" ? await cardAttempt(order.id) : undefined,
      })
    ).redirectUrl;
  } catch (err) {
    if (err instanceof OrderMovedError) return { ok: false, error: ALREADY_OPEN };
    console.error("Payment initiation failed", err);
    await cardNotOpened(order, err);
    return { ok: false, error: CARD_CLOSED, held: heldOrder(order, card) };
  }
  redirect(redirectUrl);
}
