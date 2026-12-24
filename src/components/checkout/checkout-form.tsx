"use client";

import Link from "next/link";
import { useActionState, useEffect, useMemo, useState } from "react";
import { checkPromo, checkReferral } from "@/actions/check-promo";
import { continueOrder, startCheckout, type CheckoutResult } from "@/actions/checkout";
import { formatMoney } from "@/lib/format";
import { HEARD_FROM } from "@/lib/sources/constants";
import { TellMeForm } from "@/components/marketing/inquiry-forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PriceTier {
  minQty: number;
  unitPriceCents: number;
}

export interface CheckoutVariant {
  id: string;
  label: string;
  priceDeltaCents: number;
}

export interface CheckoutMethod {
  id: string;
  label: string;
}

export function CheckoutForm(props: {
  productSlug: string;
  retailUnitCents: number;
  partnerTiers: PriceTier[];
  prefillEmail: string | null;
  isSignedIn: boolean;
  refPartner: string | null;
  /** Off for a partner buying for themselves. */
  askHeardFrom: boolean;
  variants: CheckoutVariant[];
  initialVariantId: string | null;
  initialReferralCode: string | null;
  /** A working referral link is saved, so it keeps the credit when the typed code is not one we know. */
  linkSaved: boolean;
  methods: CheckoutMethod[];
  /** Card is set up but switched off for now. */
  cardPaused: boolean;
  /** The delivery estimate, "within 24 hours of payment". */
  delivery: string;
  /** The usual target, "1 to 5 hours". */
  deliveryTarget: string;
}) {
  const [quantity, setQuantity] = useState(1);
  const [variantId, setVariantId] = useState(props.initialVariantId ?? "");
  const [method, setMethod] = useState(props.methods[0]?.id ?? "");
  const [promoCode, setPromoCode] = useState("");
  const [referral, setReferral] = useState(props.initialReferralCode ?? "");
  const [referralSeen, setReferralSeen] = useState<{ code: string; known: boolean } | null>(null);
  const [checked, setChecked] = useState<{ code: string; cents: number | null } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [heard, setHeard] = useState("");
  const [state, action, pending] = useActionState<CheckoutResult | null, FormData>(
    startCheckout,
    null,
  );

  const baseUnit = useMemo(() => {
    const applicable = props.partnerTiers
      .filter((t) => t.minQty <= quantity)
      .sort((a, b) => b.minQty - a.minQty)[0];
    return applicable?.unitPriceCents ?? props.retailUnitCents;
  }, [quantity, props.partnerTiers, props.retailUnitCents]);

  const variant = props.variants.find((v) => v.id === variantId);
  const selectedMethod = props.methods.find((m) => m.id === method);
  // Card checkout replaces the app choices with a single Buy now.
  const card = method === "blitz";
  const unitCents = baseUnit + (variant?.priceDeltaCents ?? 0);
  const subtotal = unitCents * quantity;

  // Preview only: startCheckout decides the real discount. The typed code is
  // checked on the server, so the page never holds the list of codes.
  const appliedCode = promoCode.trim().toUpperCase();
  useEffect(() => {
    if (!appliedCode) return;
    let stale = false;
    const timer = setTimeout(() => {
      checkPromo(appliedCode).then(
        (cents) => {
          if (!stale) setChecked({ code: appliedCode, cents });
        },
        () => {
          // Offline or a hiccup: no preview. Checkout still applies the code.
        },
      );
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [appliedCode]);
  const referralCode = referral.trim().toUpperCase();
  useEffect(() => {
    if (!referralCode) return;
    let stale = false;
    const timer = setTimeout(() => {
      checkReferral(referralCode).then(
        (known) => {
          if (!stale) setReferralSeen({ code: referralCode, known });
        },
        () => {
          // Offline or a hiccup: say nothing. Checkout decides the credit.
        },
      );
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [referralCode]);
  const referralUnknown = Boolean(referralCode) && referralSeen?.code === referralCode && !referralSeen.known;
  const promoResult = appliedCode && checked?.code === appliedCode ? checked : null;
  const promoValue = promoResult?.cents ?? 0;
  const promoApplied = promoValue > 0;
  const discount = promoApplied ? Math.min(promoValue, subtotal - 100) : 0;
  const total = subtotal - discount;

  const nextTier = props.partnerTiers
    .filter((t) => t.minQty > quantity)
    .sort((a, b) => a.minQty - b.minQty)[0];

  if (state?.full) return <TellMeForm product="this account" quantity={quantity} note={state.error} />;
  if (state?.held) return <CardClosed first={state} />;

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="productSlug" value={props.productSlug} />
      {props.refPartner && (
        <input type="hidden" name="ref" value={props.refPartner} />
      )}
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="method" value={method} />

      <div className="space-y-2">
        <Label htmlFor="quantity">Quantity</Label>
        <Input
          id="quantity"
          name="quantity"
          type="number"
          min={1}
          max={100}
          value={quantity}
          onChange={(e) =>
            setQuantity(Math.max(1, Math.min(100, Number(e.target.value) || 1)))
          }
          className="max-w-[120px]"
        />
        {nextTier && (
          <p className="text-xs text-brand-gold">
            Your partner rate drops to {formatMoney(nextTier.unitPriceCents)}
            /account at {nextTier.minQty}+.
          </p>
        )}
      </div>

      {props.variants.length > 1 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Options</legend>
          {props.variants.map((v) => (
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
                  name="variantChoice"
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

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          required
          defaultValue={props.prefillEmail ?? ""}
          readOnly={props.isSignedIn}
          placeholder="you@example.com"
          className={props.isSignedIn ? "opacity-70" : ""}
        />
        <p className="text-xs text-muted-foreground">
          We email your account details and updates here, double-check it.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="referralCode">Referral code (optional)</Label>
        <Input
          id="referralCode"
          name="referralCode"
          value={referral}
          onChange={(e) => setReferral(e.target.value)}
          aria-describedby={referralUnknown ? "referral-note" : undefined}
          placeholder="Have a code? Enter it here"
          className="max-w-[260px] uppercase"
        />
        {referralUnknown && (
          <p id="referral-note" className="text-xs text-destructive" role="status">
            We don&apos;t know that referral code. Check the spelling or clear it.{" "}
            {props.linkSaved ? "If you leave it, the referral link you came through still counts." : "You can still order."}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="promoCode">Promo code (optional)</Label>
        <Input
          id="promoCode"
          name="promoCode"
          value={promoCode}
          onChange={(e) => setPromoCode(e.target.value)}
          placeholder="Have a promo code? Enter it here"
          className="max-w-[260px] uppercase"
        />
        {promoApplied && (
          <p className="text-xs text-brand-gold">
            {formatMoney(discount)} off applied.
          </p>
        )}
        {promoResult && !promoApplied && (
          <p className="text-xs text-destructive" role="status">
            That promo code isn&apos;t valid. Check the spelling or leave it empty.
          </p>
        )}
      </div>

      {props.askHeardFrom && (
        <div className="space-y-2">
          <Label htmlFor="heardFrom">How did you hear about us? (optional)</Label>
          <select
            id="heardFrom"
            name="heardFrom"
            value={heard}
            onChange={(e) => setHeard(e.target.value)}
            className="h-11 w-full max-w-[260px] rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm dark:bg-input/30"
          >
            <option value="" className="bg-background">Skip this</option>
            {HEARD_FROM.map((h) => (
              <option key={h.key} value={h.key} className="bg-background">
                {h.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {!card && (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">How would you like to pay?</legend>
        {props.cardPaused && (
          <p className="text-xs text-muted-foreground">Card payments are paused for now.</p>
        )}
        {props.methods.map((m) => (
          <label
            key={m.id}
            className={`flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm transition-colors ${
              method === m.id
                ? "border-brand-gold/60 bg-brand-gold/5"
                : "border-border/60 hover:border-border"
            }`}
          >
            <input
              type="radio"
              name="methodChoice"
              value={m.id}
              checked={method === m.id}
              onChange={() => setMethod(m.id)}
              className="accent-[oklch(0.83_0.115_85)]"
            />
            {m.label}
          </label>
        ))}
      </fieldset>
      )}

      <div className="rounded-lg border border-brand-gold/30 bg-brand-gold/5 p-4 space-y-1.5">
        <p className="text-sm font-medium">
          {card ? "Pay by card" : `Pay with ${selectedMethod?.label ?? "your payment app"}`}
        </p>
        <p className="text-xs text-muted-foreground">
          {card
            ? "Next you'll go to a secure checkout page. Once your payment goes through, your order is confirmed right away."
            : "Next you'll get a payment link and your order code. Send the total with the code in the note, and we confirm it by hand, usually within a few hours."}
        </p>
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Estimated delivery:</span>{" "}
          {props.delivery}. Our usual target: {props.deliveryTarget}. We
          prepare and check your account after you order. The target is not a
          guarantee.
        </p>
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            14-day replacement-first warranty:
          </span>{" "}
          if anything&apos;s wrong, we replace the account first.
        </p>
      </div>

      <div className="flex items-start gap-2">
        <input
          id="agreeTerms"
          name="agreeTerms"
          type="checkbox"
          required
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
          className="mt-0.5 accent-[oklch(0.83_0.115_85)]"
        />
        <label htmlFor="agreeTerms" className="text-xs text-muted-foreground">
          I agree to the{" "}
          <Link href="/terms" className="underline" target="_blank">
            Terms of Service
          </Link>
          ,{" "}
          <Link href="/privacy" className="underline" target="_blank">
            Privacy Policy
          </Link>
          , and{" "}
          <Link href="/refund-policy" className="underline" target="_blank">
            Refund &amp; Replacement Policy
          </Link>
          .
        </label>
      </div>

      <div className="space-y-1 border-t border-border/60 pt-4">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">
            {quantity} × {formatMoney(unitCents)}
          </span>
          <span
            className={
              promoApplied
                ? "text-lg text-muted-foreground line-through"
                : "font-display text-3xl text-brand-gold"
            }
          >
            {formatMoney(subtotal)}
          </span>
        </div>
        {promoApplied && (
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              Promo {appliedCode}
            </span>
            <span className="font-display text-3xl text-brand-gold">
              {formatMoney(total)}
            </span>
          </div>
        )}
      </div>

      {state && !state.ok && (
        <p className="text-sm text-destructive">{state.error}</p>
      )}

      <Button
        type="submit"
        size="lg"
        disabled={pending || !agreed || !method}
        className="h-11 w-full"
      >
        {pending
          ? "Preparing your order…"
          : card
            ? "Buy now"
            : `Continue to ${selectedMethod?.label ?? "payment"}`}
      </Button>
    </form>
  );
}

/** The order is saved, only the card page did not open. The buyer goes on with the same order. */
function CardClosed({ first }: { first: CheckoutResult }) {
  const [state, action, pending] = useActionState<CheckoutResult | null, FormData>(continueOrder, first);
  const held = state?.held;
  return (
    <form action={action} className="space-y-5">
      <div role="alert" className="space-y-1.5 rounded-lg border border-brand-gold/40 bg-brand-gold/5 p-4">
        <p className="text-sm">{state?.error}</p>
        {held && (
          <p className="text-sm text-muted-foreground">
            Order <span className="font-mono text-foreground">{held.orderCode}</span>, {formatMoney(held.totalCents)}
          </p>
        )}
      </div>
      {held ? (
        <>
          <input type="hidden" name="orderCode" value={held.orderCode} />
          {held.methods.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Pay another way</p>
              <div className="grid gap-2 sm:grid-cols-3">
                {held.methods.map((m) => (
                  <Button key={m.id} type="submit" name="choice" value={m.id} size="lg" disabled={pending} className="h-11 w-full">
                    {m.label}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                You get a payment link and your order code. Put the code in the note, and we confirm the payment by hand.
              </p>
            </div>
          )}
          {held.card && (
            <Button type="submit" name="choice" value="blitz" size="lg" variant="outline" disabled={pending} className="h-11 w-full">
              {pending ? "One moment…" : "Try the card page again"}
            </Button>
          )}
        </>
      ) : (
        <Button asChild size="lg" className="h-11 w-full">
          <Link href="/accounts">Start a new order</Link>
        </Button>
      )}
    </form>
  );
}
