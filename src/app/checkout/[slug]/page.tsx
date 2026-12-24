import Link from "next/link";
import { cookies } from "next/headers";
import { AFF_COOKIE, cleanAffCode } from "@/lib/affiliate-ref";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { isReferralCode } from "@/lib/orders/credit-code";
import {
  partnerPricingRules,
  partners,
  productVariants,
  products,
} from "@/lib/db/schema";
import { auth } from "@/lib/auth";
import { formatMoney } from "@/lib/format";
import { cardState } from "@/lib/payments/blitz";
import { checkoutRails } from "@/lib/payments/app-rails";
import { canTake, etaText, getDelivery, targetText } from "@/lib/delivery-window";
import { TellMeForm } from "@/components/marketing/inquiry-forms";
import { CheckoutForm, type PriceTier } from "@/components/checkout/checkout-form";
import { Badge } from "@/components/ui/badge";

export const metadata = { title: "Checkout" };
// Room for a slow card provider, so its failure is still saved.
export const maxDuration = 60;

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ref?: string; variant?: string; code?: string }>;
}) {
  const [{ slug }, { ref, variant, code }] = await Promise.all([
    params,
    searchParams,
  ]);
  const product = await db.query.products.findFirst({
    where: and(eq(products.slug, slug), eq(products.active, true)),
  });
  if (!product) notFound();

  const variants = await db.query.productVariants.findMany({
    where: eq(productVariants.productId, product.id),
    orderBy: asc(productVariants.sort),
  });

  const linkCode = cleanAffCode((await cookies()).get(AFF_COOKIE)?.value);
  const linkSaved = await isReferralCode(db, linkCode ?? "");
  const session = await auth();
  let partnerTiers: PriceTier[] = [];
  let isPartner = false;
  if (session?.user) {
    const partner = await db.query.partners.findFirst({
      where: and(
        eq(partners.userId, session.user.id),
        eq(partners.status, "approved"),
      ),
    });
    if (partner) {
      isPartner = true;
      const rules = await db.query.partnerPricingRules.findMany({
        where: and(
          eq(partnerPricingRules.partnerId, partner.id),
          eq(partnerPricingRules.productId, product.id),
        ),
        orderBy: asc(partnerPricingRules.minQty),
      });
      partnerTiers = rules.map((r) => ({
        minQty: r.minQty,
        unitPriceCents: r.unitPriceCents,
      }));
    }
  }

  const [open, delivery, card] = await Promise.all([canTake(db, 1), getDelivery(db), cardState()]);

  return (
    <main className="bg-atmosphere min-h-screen">
      <div className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <Link
          href={`/accounts/${product.slug}`}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Back to {product.name}
        </Link>
        <div className="mt-6 rounded-2xl border border-border/60 bg-card/70 p-8">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-medium">
                {product.name}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {formatMoney(product.retailPriceCents)} per account
                {partnerTiers.length > 0 && " · partner rates active"}
              </p>
            </div>
            {partnerTiers.length > 0 && (
              <Badge
                variant="outline"
                className="border-brand-gold/40 text-brand-gold"
              >
                Partner pricing
              </Badge>
            )}
          </div>
          <div className="gold-hairline my-6" />
          {!open ? <TellMeForm product={product.name} /> : <CheckoutForm
            productSlug={product.slug}
            retailUnitCents={product.retailPriceCents}
            partnerTiers={partnerTiers}
            prefillEmail={session?.user?.email ?? null}
            isSignedIn={Boolean(session?.user)}
            refPartner={ref ?? null}
            askHeardFrom={!isPartner}
            variants={variants.map((v) => ({
              id: v.id,
              label: v.label,
              priceDeltaCents: v.priceDeltaCents,
            }))}
            initialVariantId={
              variants.find((v) => v.id === variant)?.id ??
              variants[0]?.id ??
              null
            }
            initialReferralCode={cleanAffCode(code) ?? linkCode ?? ((ref ?? "").toUpperCase() || null)}
            linkSaved={linkSaved}
            delivery={etaText(delivery)}
            deliveryTarget={targetText(delivery)}
            methods={
              card === "on"
                ? [{ id: "blitz", label: "Card" }]
                : checkoutRails().map((r) => ({ id: r.id, label: r.label }))
            }
            cardPaused={card === "paused"}
          />}
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground">
          We email your account details once your account is prepared and
          checked, with a 14-day replacement-first warranty. See our{" "}
          <Link href="/warranty" className="underline">
            warranty policy
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
