"use client";

import { useMemo, useState, useTransition } from "react";
import { portalPlaceOrder, portalQuoteAction } from "@/actions/portal";
import { formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Item = { productId: string; name: string; tiers: { minQty: number; unitPriceCents: number }[]; ready: number };
type Quote = { productId: string; name: string; quantity: number; unitPriceCents: number; totalCents: number; readyNow: number; toSource: number };

const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The smallest quantity with an approved price, so the first review is not refused. */
const smallest = (item?: Item) => String(item?.tiers.length ? Math.min(...item.tiers.map((t) => t.minQty)) : 1);

export function OrderForm({ items }: { items: Item[] }) {
  const [productId, setProductId] = useState(items[0]?.productId ?? "");
  const [qty, setQty] = useState(() => smallest(items[0]));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(newKey);
  const [pending, start] = useTransition();
  const item = useMemo(() => items.find((i) => i.productId === productId), [items, productId]);

  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground">
        No products have an approved price for your organization yet. Ask ACCSHOPP to set one up.
      </p>
    );
  }

  const review = () =>
    start(async () => {
      setError(null);
      setAck(false);
      const r = await portalQuoteAction(productId, Number(qty));
      if (r.ok) {
        setQuote(r.quote);
        setKey(newKey());
      } else {
        setQuote(null);
        setError(r.error);
      }
    });

  const place = () =>
    start(async () => {
      if (!quote) return;
      setError(null);
      const r = await portalPlaceOrder({
        productId: quote.productId,
        quantity: quote.quantity,
        expectedTotalCents: quote.totalCents,
        requestKey: key,
        acknowledged: ack,
      });
      if (r.ok) window.location.assign(r.payPath);
      else setError(r.error);
    });

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Product</span>
          <select
            value={productId}
            onChange={(e) => {
              setProductId(e.target.value);
              setQty(smallest(items.find((i) => i.productId === e.target.value)));
              setQuote(null);
            }}
            className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
          >
            {items.map((i) => (
              <option key={i.productId} value={i.productId}>
                {i.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Units</span>
          <Input
            type="number"
            min={1}
            inputMode="numeric"
            value={qty}
            onChange={(e) => {
              setQty(e.target.value);
              setQuote(null);
            }}
          />
        </label>
      </div>

      {item && (
        <div className="rounded-lg border border-border/60 bg-brand-raised/40 p-3 text-sm">
          <p className="font-medium">Your prices</p>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {item.tiers.map((t) => (
              <li key={t.minQty}>
                {t.minQty === 1 ? "Any quantity" : `${t.minQty} or more`}: {formatMoney(t.unitPriceCents)} each
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">
            {item.ready > 0 ? `${item.ready} verified ${item.ready === 1 ? "unit is" : "units are"} in stock right now.` : "No verified units are in stock right now."} Stock
            isn&apos;t held until ACCSHOPP assigns it to your paid order.
          </p>
        </div>
      )}

      <Button onClick={review} disabled={pending} className="w-full">
        Review order
      </Button>

      {quote && (
        <div className="space-y-3 rounded-lg border border-brand-gold/40 p-4 text-sm">
          <p className="font-medium">Review</p>
          <dl className="grid grid-cols-2 gap-y-1">
            <dt className="text-muted-foreground">Product</dt>
            <dd className="text-right">{quote.name}</dd>
            <dt className="text-muted-foreground">Units</dt>
            <dd className="text-right">{quote.quantity}</dd>
            <dt className="text-muted-foreground">Price each</dt>
            <dd className="text-right">{formatMoney(quote.unitPriceCents)}</dd>
            <dt className="font-medium">Total</dt>
            <dd className="text-right font-medium">{formatMoney(quote.totalCents)}</dd>
          </dl>
          <div className="space-y-1 text-muted-foreground">
            {quote.toSource === 0 ? (
              <p>Enough verified stock is in hand for this order right now. Stock isn&apos;t held for you, so it can still change before ACCSHOPP assigns it.</p>
            ) : (
              <p>
                {quote.quantity - quote.toSource > 0 ? `${quote.quantity - quote.toSource} can come from stock in hand. ` : ""}
                {quote.toSource} {quote.toSource === 1 ? "unit has" : "units have"} to be sourced after payment. There&apos;s no fixed date for sourced
                units: ACCSHOPP hands each one over once it&apos;s been verified.
              </p>
            )}
            <p>Each unit&apos;s 14 day warranty starts on the day ACCSHOPP hands it over to you, not on payment. A unit can be replaced once, and the replacement keeps the original end date.</p>
            <p>The payment link stays open for 2 days.</p>
          </div>
          {quote.toSource > 0 && (
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1" />
              <span>I understand {quote.toSource === 1 ? "one unit is" : "some units are"} sourced after payment, with no fixed date.</span>
            </label>
          )}
          <Button onClick={place} disabled={pending || (quote.toSource > 0 && !ack)} className="w-full">
            {pending ? "Opening payment" : `Confirm and pay ${formatMoney(quote.totalCents)}`}
          </Button>
        </div>
      )}

      {error && <p className="text-center text-sm text-destructive">{error}</p>}
    </div>
  );
}
