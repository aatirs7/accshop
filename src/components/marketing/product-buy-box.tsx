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

export function ProductBuyBox({
  slug,
  basePriceCents,
  compareAtPriceCents,
  delivery,
  variants,
  payMethods,
}: {
  slug: string;
  basePriceCents: number;
  compareAtPriceCents: number | null;
  /** "1 to 5 days", or null when no order can be promised right now. */
  delivery: string | null;
  variants: BuyVariant[];
  /** Live payment rails, e.g. "PayPal, Venmo, or Cash App". */
  payMethods: string;
}) {
  const [variantId, setVariantId] = useState(variants[0]?.id ?? "");
  const selected = variants.find((v) => v.id === variantId);
  const price = basePriceCents + (selected?.priceDeltaCents ?? 0);

  const checkoutHref = useMemo(() => {
    const qs = variantId ? `?variant=${variantId}` : "";
    return `/checkout/${slug}${qs}`;
  }, [slug, variantId]);

  return (
    <aside className="h-fit rounded-2xl border border-brand-gold/25 bg-card/70 p-8 lg:sticky lg:top-24">
      <p className="text-sm text-muted-foreground">Price per account</p>
      <div className="mt-1 flex items-end gap-3">
        <p className="font-display text-5xl text-brand-gold">
          {formatMoney(price)}
        </p>
        {compareAtPriceCents && compareAtPriceCents > price && (
          <p className="mb-1 text-lg text-muted-foreground line-through">
            {formatMoney(compareAtPriceCents)}
          </p>
        )}
      </div>

      <div className="mt-5 rounded-lg border border-border/60 p-3 text-sm">
        <p className="font-medium">{delivery ? "Available to order" : "Not taking new orders right now"}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {delivery
            ? `Estimated delivery: ${delivery} after payment. We prepare and check your account after you order.`
            : "Leave your email and we'll write when we can give you a real delivery time."}
        </p>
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
        className="mt-6 h-14 w-full rounded-full text-base font-semibold shadow-lg shadow-brand-gold/20 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-brand-gold/30"
      >
        <Link href={checkoutHref}>{delivery ? "Buy an account" : "Ask to be told"}</Link>
      </Button>
      <div className="mt-6">
        <TrustIcons />
      </div>

      <div className="gold-hairline my-6" />
      <ul className="space-y-3 text-sm text-muted-foreground">
        <li>✓ Pay with {payMethods}</li>
        <li>✓ 14-day replacement warranty</li>
      </ul>
      <p className="mt-6 text-center text-xs text-muted-foreground">
        Ordering 10+?{" "}
        <Link href="/bulk" className="underline">
          Get bulk pricing
        </Link>
      </p>
    </aside>
  );
}
