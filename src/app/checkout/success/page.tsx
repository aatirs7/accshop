import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { deliveryServerOn } from "@/lib/account-delivery/config";
import { sentCounts } from "@/lib/account-delivery/send";
import { env } from "@/lib/env";
import { etaText, orderWindow } from "@/lib/delivery-window";
import { pipelineStage } from "@/lib/orders/status";
import { isAppRail } from "@/lib/payments/app-rails";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Order status" };

/** What a buyer sees at each point. Anyone with the order code can open this page, so it shows no name, email or login. */
function progress(stage: string, eta: string, appPayment: boolean): [string, string] {
  switch (stage) {
    case "awaiting_payment":
      return appPayment
        ? ["Waiting for payment", `We have not confirmed a payment for this order yet. If you already sent it, we confirm by hand, usually within a few hours.${eta}${eta && " The time starts when we confirm your payment."}`]
        : ["Order received", `Your payment is being confirmed. Once it clears, we prepare your account and send your login details.${eta}`];
    case "cancelled":
      return ["Order closed", "This order was closed without a confirmed payment. If you did pay, email us with your order code and we will look into it."];
    case "refunded":
      return ["Order refunded", "This order is marked as refunded."];
    case "sourcing":
      return ["Payment confirmed ✓", `We're preparing your account now and will send your login details.${eta}`];
    case "credentials_ready":
      return ["Your order is prepared", "Your account is prepared and checked. Your login details come next. Your 14-day replacement warranty starts when we send them."];
    default:
      return ["Delivered ✓", "We sent your login details. If you can't find them, email us with your order code."];
  }
}

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ oc?: string; cancelled?: string }>;
}) {
  const { oc, cancelled } = await searchParams;
  const order = oc
    ? await db.query.orders.findFirst({
        where: eq(orders.orderCode, oc.trim().toUpperCase()),
      })
    : null;

  if (oc && !order) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-md rounded-2xl border border-border/60 bg-card/70 p-10 text-center">
          <h1 className="font-display text-2xl">We can&apos;t find that order</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Check the link or the order code. If you already paid, email{" "}
            <a href={`mailto:${env.SUPPORT_EMAIL}`} className="text-brand-gold underline">
              {env.SUPPORT_EMAIL}
            </a>{" "}
            and we will look it up.
          </p>
        </div>
      </main>
    );
  }
  if (!order || cancelled) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-md rounded-2xl border border-border/60 bg-card/70 p-10 text-center">
          <h1 className="font-display text-2xl">Checkout not completed</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            No payment was taken. You can try again whenever you&apos;re ready.
          </p>
          <Button asChild className="mt-6">
            <Link href="/accounts">Back to accounts</Link>
          </Button>
        </div>
      </main>
    );
  }

  const w = orderWindow(order);
  const eta = w ? ` Estimated delivery: ${etaText(w)}. This is an estimate, not a guarantee.` : "";
  const appPayment = order.paymentStatus === "pending" && isAppRail(order.paymentMethod);
  const stage = pipelineStage(order).key;
  // Numbers only: anyone with the order code can open this page.
  const byLink = order.paymentStatus === "paid" && deliveryServerOn() ? await sentCounts(db, order.id) : null;
  const [title, words] = !byLink
    ? progress(stage, eta, appPayment)
    : byLink.delivered < byLink.total
      ? [`${byLink.delivered} of ${byLink.total} delivered`, `We emailed the private link for the accounts that are ready to the address on your order. The rest follow in their own email.${eta}`]
      : ["Delivered ✓", "We emailed a private link to the address on your order. It opens with a code we send to that same address. If you can't find it, email us with your order code."];
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-2xl border border-brand-gold/40 bg-card/70 p-10 text-center">
        <h1 className="font-display text-3xl text-brand-gold">
          {title}
        </h1>
        <p className="mt-2 font-mono text-sm tracking-[0.15em] text-muted-foreground">
          {order.orderCode}
        </p>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
          {words}
        </p>
        {appPayment && (
          <Button asChild className="mt-6">
            <Link href={`/checkout/pay/${order.orderCode}`}>See how to pay</Link>
          </Button>
        )}
        <div className="mt-6 rounded-lg border border-border/60 bg-brand-raised/40 p-4 text-sm">
          <p className="font-medium">Questions about your order?</p>
          <p className="mt-1 text-muted-foreground">
            Email us anytime at{" "}
            <a
              href={`mailto:${env.SUPPORT_EMAIL}`}
              className="text-brand-gold underline"
            >
              {env.SUPPORT_EMAIL}
            </a>
          </p>
          {stage === "warranty_active" && (
            <p className="mt-2 text-muted-foreground">
              Problem with the account?{" "}
              <Link href="/warranty#claim" className="text-brand-gold underline">
                File a warranty claim
              </Link>
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
