"use client";

import Link from "next/link";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  acceptReviewedPaymentAction,
  cancelWholesaleLinkAction,
  checkWholesalePaymentAction,
  closeWholesaleReviewAction,
  createWholesaleLinkAction,
  recordPrepaidDeliveryAction,
  type WholesaleActionResult,
} from "@/actions/admin/wholesale";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const selectClass = "mt-1 block h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm";

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Dollars typed by the admin to cents, or null when it isn't a plain amount. */
function toCents(v: string): number | null {
  const t = v.replace(/[$,\s]/g, "");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export function CopyLinkButton(props: { url: string; label?: string; variant?: "default" | "outline" | "ghost" }) {
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant ?? "outline"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(props.url);
          toast.success("Link copied");
        } catch {
          toast.error("Could not copy. Select the link and copy it by hand.");
        }
      }}
    >
      {props.label ?? "Copy link"}
    </Button>
  );
}

export type WholesaleFormOption = { id: string; name: string };
export type WholesaleFormRule = { partnerId: string; productId: string; minQty: number; unitPriceCents: number };

/**
 * Create a wholesale payment link: an approved partner, a product, a
 * quantity and the negotiated unit price. The total is shown before saving
 * and worked out again by the server. On success the link is shown at once
 * with a copy button. Nothing is sent to the partner from here.
 */
export function WholesaleLinkForm(props: {
  partners: WholesaleFormOption[];
  products: WholesaleFormOption[];
  rules: WholesaleFormRule[];
  /** Set on a partner's own page: the partner is fixed. */
  partnerId?: string;
  blitzReady: boolean;
  /** The shop's card checkout is switched off, so a link may not open either. */
  cardPaused?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [partnerId, setPartnerId] = useState(props.partnerId ?? props.partners[0]?.id ?? "");
  const [productId, setProductId] = useState(props.products[0]?.id ?? "");
  const [quantity, setQuantity] = useState("");
  const [unitPrice, setUnitPrice] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [days, setDays] = useState("2");
  const [made, setMade] = useState<{ url: string; orderCode: string; bulkSaleId: string } | null>(null);
  const key = useRef(newKey());

  const qty = /^\d{1,4}$/.test(quantity) ? Number(quantity) : 0;
  const unitCents = toCents(unitPrice);
  const totalCents = qty > 0 && unitCents ? qty * unitCents : null;
  // The partner's own wholesale pricing rule for this quantity, offered as a hint only.
  const suggested = useMemo(() => {
    const fits = props.rules
      .filter((r) => r.partnerId === partnerId && r.productId === productId && r.minQty <= Math.max(qty, 1))
      .sort((a, b) => b.minQty - a.minQty)[0];
    return fits?.unitPriceCents ?? null;
  }, [props.rules, partnerId, productId, qty]);

  if (!props.blitzReady) {
    return (
      <p className="text-sm text-muted-foreground">
        Payment links need Blitz. Add the Blitz API key on{" "}
        <Link href="/admin/payments" className="underline">
          Payments
        </Link>{" "}
        first.
      </p>
    );
  }
  if (props.partners.length === 0) {
    return <p className="text-sm text-muted-foreground">No approved partners yet. Approve a partner application first.</p>;
  }

  return (
    <div className="space-y-4">
      {props.cardPaused && (
        <p className="rounded-lg border border-border/60 p-3 text-sm text-muted-foreground">
          Card payments are paused on the shop. A payment link is paid by card too, so it can fail to open until the card service is back.
        </p>
      )}
      <form
        className="grid gap-4 text-left sm:grid-cols-2 lg:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (totalCents == null) {
            toast.error("Enter the quantity and the unit price.");
            return;
          }
          if (!window.confirm(`Create a payment link for ${qty} at ${money(unitCents!)} each, ${money(totalCents)} in total? The price and quantity are locked once it is made.`)) return;
          const fd = new FormData();
          fd.set("partnerId", partnerId);
          fd.set("productId", productId);
          fd.set("quantity", String(qty));
          fd.set("unitPrice", (unitCents! / 100).toFixed(2));
          fd.set("total", (totalCents / 100).toFixed(2));
          fd.set("currency", "USD");
          fd.set("buyerEmail", buyerEmail);
          fd.set("expiresInDays", days);
          fd.set("requestKey", key.current);
          startTransition(async () => {
            const r = await createWholesaleLinkAction(fd);
            if (r.ok) {
              setMade(r);
              key.current = newKey();
              setQuantity("");
              setUnitPrice("");
              setBuyerEmail("");
              toast.success("Payment link created. Nothing was sent to anyone.");
              router.refresh();
            } else {
              toast.error(r.error);
            }
          });
        }}
      >
        {!props.partnerId && (
          <div>
            <Label className="text-xs">Partner</Label>
            <select className={selectClass} value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
              {props.partners.map((p) => (
                <option key={p.id} value={p.id} className="bg-card">
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <Label className="text-xs">Product</Label>
          <select className={selectClass} value={productId} onChange={(e) => setProductId(e.target.value)}>
            {props.products.map((p) => (
              <option key={p.id} value={p.id} className="bg-card">
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label className="text-xs">Quantity</Label>
          <Input className="mt-1" inputMode="numeric" required placeholder="e.g. 5" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, "").slice(0, 4))} />
        </div>
        <div>
          <Label className="text-xs">Unit price ($)</Label>
          <Input className="mt-1" inputMode="decimal" required placeholder="0.00" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
          {suggested != null && (
            <button type="button" className="mt-1 text-xs text-muted-foreground underline" onClick={() => setUnitPrice((suggested / 100).toFixed(2))}>
              Use this partner&apos;s wholesale price, {money(suggested)}
            </button>
          )}
        </div>
        <div>
          <Label className="text-xs">Buyer email (optional)</Label>
          <Input className="mt-1" type="email" placeholder="For your records only" value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} />
        </div>
        <div>
          <Label className="text-xs">Link stays open for</Label>
          <select className={selectClass} value={days} onChange={(e) => setDays(e.target.value)}>
            {["1", "2", "3", "7", "14", "30"].map((d) => (
              <option key={d} value={d} className="bg-card">
                {d === "2" ? "48 hours" : d === "1" ? "1 day" : `${d} days`}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2 lg:col-span-3">
          <p className="text-sm">
            Total (USD): <span className="font-semibold">{totalCents != null ? money(totalCents) : "enter quantity and unit price"}</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            No promo code, affiliate discount or commission applies to a payment link. The order stays unpaid and out of your revenue until Blitz confirms the exact total.
          </p>
          <Button type="submit" size="sm" className="mt-3" disabled={pending || totalCents == null}>
            {pending ? "Creating…" : "Create payment link"}
          </Button>
        </div>
      </form>

      {made && (
        <div className="space-y-2 rounded-md border border-brand-success/50 p-3 text-center">
          <p className="text-sm font-medium">Payment link for {made.orderCode}</p>
          <Input readOnly value={made.url} onFocus={(e) => e.currentTarget.select()} className="text-center font-mono text-xs" aria-label="Payment link" />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <CopyLinkButton url={made.url} variant="default" />
            <Button asChild size="sm" variant="outline">
              <Link href={`/admin/allocations/bulk/${made.bulkSaleId}`}>Open bulk order</Link>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Copy it and send it to the partner yourself. Anyone with this link can see and pay this order.</p>
        </div>
      )}
    </div>
  );
}

function useRun() {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<WholesaleActionResult>, fallback: string) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(r.message ?? fallback);
        router.refresh();
      } else {
        toast.error(r.error);
      }
    });
  return { pending, run };
}

/** The buttons on a payment link order: check, cancel, and the two review decisions. */
export function WholesalePaymentActions(props: {
  bulkSaleId: string;
  canCheck: boolean;
  canCancel: boolean;
  cancelNote: string;
  canAccept: boolean;
  canCloseReview: boolean;
}) {
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      {props.canCheck && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => checkWholesalePaymentAction(props.bulkSaleId), "Checked")}>
          {pending ? "Working…" : "Check payment"}
        </Button>
      )}
      {props.canAccept && (
        <Button
          size="sm"
          disabled={pending}
          onClick={() => {
            if (!window.confirm("Accept this payment and mark the order paid? Blitz is asked again first, and only one payment for the exact total can be accepted.")) return;
            run(() => acceptReviewedPaymentAction(props.bulkSaleId), "Payment accepted");
          }}
        >
          Accept payment
        </Button>
      )}
      {props.canCloseReview && (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            const note = window.prompt("Close this review without counting the payment. Say what was done, for example: refunded in Blitz.");
            if (note === null) return;
            run(async () => closeWholesaleReviewAction(props.bulkSaleId, note), "Review closed");
          }}
        >
          Close review
        </Button>
      )}
      {props.canCancel && (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(`Cancel this payment link? ${props.cancelNote}`)) return;
            run(() => cancelWholesaleLinkAction(props.bulkSaleId), "Link cancelled");
          }}
        >
          Cancel link
        </Button>
      )}
    </div>
  );
}

/**
 * The exception for a unit that was really handed over before the order was
 * paid. It needs the real day, a reason and a ticked confirmation, and it is
 * written to the order's history with the admin's name.
 */
export function PrepaidDeliveryForm(props: { slotId: string; maxDay: string }) {
  const { pending, run } = useRun();
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Record a unit already delivered</summary>
      <form
        className="mt-2 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => recordPrepaidDeliveryAction(props.slotId, day, reason, confirmed), "Recorded. Nothing was sent to anyone.");
        }}
      >
        <p className="text-xs text-muted-foreground">
          Only for a unit the student already has. Its 14 days run from the day you enter, and paying the order later does not restart them. This is saved in the order history with your name.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <input
            type="date"
            value={day}
            max={props.maxDay}
            required
            onChange={(e) => setDay(e.target.value)}
            aria-label="Day it was really delivered"
            className="h-8 rounded-md border border-input bg-transparent px-2 text-sm [color-scheme:dark]"
          />
          <Input className="h-8 w-full sm:w-64" required minLength={5} maxLength={500} placeholder="Why it was handed over before payment" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <label className="flex items-center justify-center gap-2 text-xs">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          I confirm this unit was already handed over on that day.
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={pending || !day || !confirmed || reason.trim().length < 5}>
          {pending ? "Saving…" : "Record delivery"}
        </Button>
      </form>
    </details>
  );
}
