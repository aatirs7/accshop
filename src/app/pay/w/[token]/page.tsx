import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatDate, formatMoney } from "@/lib/format";
import { publicOrderByToken } from "@/lib/wholesale/store";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

// A private page: never indexed, and the address is never passed on to
// another site as a referrer.
export const metadata: Metadata = {
  title: "Wholesale order",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * The private wholesale order page a partner opens from the link the admin
 * sends them. Opening it only reads: no checkout is opened and nothing is
 * changed until the buyer presses Pay, which posts to the checkout route.
 */
export default async function WholesalePayPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ back?: string; busy?: string }>;
}) {
  const { token } = await params;
  const { back, busy } = await searchParams;
  const order = await publicOrderByToken(db, token);
  if (!order) notFound();

  const heading: Record<typeof order.status, string> = {
    unpaid: "Wholesale order",
    paid: "Payment confirmed",
    expired: "This link has expired",
    cancelled: "This link is no longer active",
    payment_review: "We are checking this payment",
  };
  const note: Record<typeof order.status, string> = {
    unpaid: back
      ? "We have not received a confirmation for this order yet. If you just paid, it can take a few minutes to show here. You will not be charged twice for refreshing this page."
      : `Pay by card on our secure checkout. This link is open until ${formatDate(order.expiresAt)}.`,
    paid: `Thank you. Your payment of ${formatMoney(order.totalCents)} has been received${order.paidAt ? ` on ${formatDate(order.paidAt)}` : ""}.`,
    expired: "No payment can be made on this link any more. Ask us for a new one.",
    cancelled: "No payment can be made on this link. Ask us for a new one if you still need it.",
    payment_review: "A payment was received on this order and our team is reviewing it. We will be in touch. Please do not pay again.",
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-brand-gold/40 bg-card/70 p-8 text-center sm:p-10">
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">ACCSHOPP</p>
        <p className="mt-3 font-display text-3xl text-brand-gold">{heading[order.status]}</p>
        <p className="mt-2 font-mono text-sm tracking-[0.15em] text-muted-foreground">{order.orderCode}</p>

        <dl className="mt-6 space-y-2 rounded-lg border border-border/60 bg-brand-raised/40 p-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">For</dt>
            <dd className="text-right font-medium">{order.partnerName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Product</dt>
            <dd className="text-right font-medium">{order.productName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Quantity</dt>
            <dd className="text-right font-medium">{order.quantity}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Unit price</dt>
            <dd className="text-right font-medium">{formatMoney(order.unitPriceCents)}</dd>
          </div>
          <div className="flex justify-between gap-4 border-t border-border/60 pt-2">
            <dt className="text-muted-foreground">Total ({order.currency})</dt>
            <dd className="text-right text-base font-semibold">{formatMoney(order.totalCents)}</dd>
          </div>
        </dl>

        <p className="mt-5 text-sm leading-relaxed text-muted-foreground">{note[order.status]}</p>
        {busy && order.status === "unpaid" && (
          <p className="mt-3 text-sm text-brand-warning">The checkout could not be opened just now. Please try again in a minute.</p>
        )}

        {order.status === "unpaid" && (
          <form method="post" action={`/pay/w/${token}/checkout`} className="mt-6">
            <Button type="submit" size="lg" className="w-full">
              Pay {formatMoney(order.totalCents)} by card
            </Button>
          </form>
        )}

        <p className="mt-6 text-xs text-muted-foreground">
          Questions? Email{" "}
          <a href={`mailto:${env.SUPPORT_EMAIL}`} className="text-brand-gold underline">
            {env.SUPPORT_EMAIL}
          </a>
        </p>
      </div>
    </main>
  );
}
