"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { TrustIcons } from "@/components/marketing/trust-icons";

export interface BuyVariant {
  id: string;
  label: string;
  priceDeltaCents: number;
}

const STOCK: Record<
  string,
  { label: string; pct: number; tone: string }
> = {
  high: { label: "In stock", pct: 72, tone: "bg-brand-success" },
  low: { label: "Low stock", pct: 34, tone: "bg-brand-warning" },
  extremely_low: {
    label: "Extremely Low, few left",
    pct: 12,
    tone: "bg-destructive",
  },
};

export function ProductBuyBox({
  slug,
  basePriceCents,
  compareAtPriceCents,
  stockLabel,
  variants,
  payMethods,
}: {
  slug: string;
  basePriceCents: number;
  compareAtPriceCents: number | null;
  stockLabel: string;
  variants: BuyVariant[];
  /** Live payment rails, e.g. "PayPal, Venmo, or Cash App". */
  payMethods: string;
}) {
  const [variantId, setVariantId] = useState(variants[0]?.id ?? "");
  const selected = variants.find((v) => v.id === variantId);
  const price = basePriceCents + (selected?.priceDeltaCents ?? 0);
  const stock = STOCK[stockLabel] ?? STOCK.high;

  const checkoutHref = useMemo(() => {
    const qs = variantId ? `?variant=${variantId}` : "";
    return `/checkout/${slug}${qs}`;
  }, [slug, variantId]);

  return (
    <aside className="h-fit rounded-2xl border border-brand-gold/25 bg-card/70 p-5 sm:p-8 lg:sticky lg:top-24">
      <p className="text-sm text-muted-foreground">Price per account</p>
      <div className="mt-1 flex items-end gap-3">
        <p className="font-display text-4xl text-brand-gold sm:text-5xl">
          {formatMoney(price)}
        </p>
        {compareAtPriceCents && compareAtPriceCents > price && (
          <p className="mb-1 text-lg text-muted-foreground line-through">
            {formatMoney(compareAtPriceCents)}
          </p>
        )}
      </div>

      {/* Stock scarcity */}
      <div className="mt-4 sm:mt-5">
        <div className="flex justify-between text-xs">
          <span className="font-medium">Stock: {stock.label}</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border">
          <div
            className={`h-full rounded-full ${stock.tone}`}
            style={{ width: `${stock.pct}%` }}
          />
        </div>
      </div>

      {/* Variant selector */}
      {variants.length > 1 && (
        <fieldset className="mt-6 space-y-2">
          <legend className="text-sm font-medium">Options</legend>
          {variants.map((v) => (
            <label
              key={v.id}
              className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 text-sm transition-colors ${
                variantId === v.id
                  ? "border-brand-gold/60 bg-brand-gold/5"
                  : "border-border/60 hover:border-border"
              }`}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="variant"
                  value={v.id}
                  checked={variantId === v.id}
                  onChange={() => setVariantId(v.id)}
                  className="accent-[oklch(0.83_0.115_85)]"
                />
                {v.label}
              </span>
              {v.priceDeltaCents > 0 && (
                <span className="text-brand-gold">
                  +{formatMoney(v.priceDeltaCents)}
                </span>
              )}
            </label>
          ))}
        </fieldset>
      )}

      {/* Primary action, kept high in the buy box */}
      <Button
        asChild
        size="lg"
        className="mt-5 h-14 w-full rounded-full sm:mt-6 text-base font-semibold shadow-lg shadow-brand-gold/20 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-brand-gold/30"
      >
        <Link href={checkoutHref}>Buy an account</Link>
      </Button>
      {/* Phones keep the buy box to price and button; these extras show
          further down the page there (see BuyBoxExtras on the product page). */}
      <div className="hidden lg:block">
        <BuyBoxExtras payMethods={payMethods} />
      </div>
    </aside>
  );
}

/** Trust icons, payment and delivery lines, and the bulk link. */
export function BuyBoxExtras({ payMethods }: { payMethods: string }) {
  return (
    <>
      <div className="mt-6">
        <TrustIcons />
      </div>

      <div className="gold-hairline my-6" />
      <ul className="space-y-3 text-sm text-muted-foreground">
        <li>✓ Pay with {payMethods}</li>
        <li>✓ Account emailed to you within 1-5 hours</li>
        <li>✓ 14-day replacement warranty</li>
      </ul>
      <p className="mt-6 text-center text-xs text-muted-foreground">
        Ordering 10+?{" "}
        <Link href="/bulk" className="underline">
          Get bulk pricing
        </Link>
      </p>
    </>
  );
}
