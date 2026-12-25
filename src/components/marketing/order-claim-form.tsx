"use client";

import { startTransition, useActionState } from "react";
import { formatDate } from "@/lib/format";
import { submitOrderClaim, type ClaimResult } from "@/actions/claims";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** A warranty claim with an order code and email, no sign-in. */
export function OrderClaimForm({ orderCode }: { orderCode?: string }) {
  const [state, action, pending] = useActionState<ClaimResult | null, FormData>(submitOrderClaim, null);
  if (state?.ok) {
    return (
      <div role="status" className="rounded-lg border border-brand-gold/40 bg-brand-gold/5 p-6 text-center">
        <p className="font-display text-lg text-brand-gold">Claim received ✓</p>
        <p className="mt-2 text-sm text-muted-foreground">We review claims within 24 to 48 hours and reply to the email on your order.</p>
      </div>
    );
  }
  return (
    // Sent by hand, because React empties the form after an action and the buyer would type it all again. `action` covers a tap before the page has finished loading.
    <form
      action={action}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="space-y-4 text-left"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="claim-code">Order code</Label>
          <Input id="claim-code" name="orderCode" required minLength={3} maxLength={40} defaultValue={orderCode} autoCapitalize="characters" autoComplete="off" className="h-11 uppercase" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="claim-email">Email on the order</Label>
          <Input id="claim-email" name="email" type="email" required maxLength={200} autoComplete="email" className="h-11" />
        </div>
      </div>
      {state && !state.ok && state.accounts && (
        <div className="space-y-2">
          <Label htmlFor="claim-account">Which account?</Label>
          <select id="claim-account" name="account" required defaultValue="" className="h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:text-sm">
            <option value="" disabled>
              Pick one
            </option>
            {state.accounts.map((a) => (
              <option key={a.number} value={a.number}>
                Account {a.number}
                {a.deliveredAt ? `, delivered ${formatDate(new Date(a.deliveredAt))}` : ""}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">Not sure which number it is? Also write its TikTok username below.</p>
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="claim-reason">What happened?</Label>
        <Textarea id="claim-reason" name="reason" rows={4} required minLength={10} maxLength={2000} aria-describedby="claim-note" />
        <p id="claim-note" className="text-xs text-muted-foreground">Say what TikTok shows and the day it started. Never send a password.</p>
      </div>
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      {state && !state.ok && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="h-11">
        {pending ? "Sending…" : "Send claim"}
      </Button>
    </form>
  );
}
