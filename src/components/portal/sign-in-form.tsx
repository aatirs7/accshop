"use client";

import { useActionState } from "react";
import { portalSignInStep, type SignInState } from "@/actions/portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Two steps on one page: email, then the 6 digit code. Both are posted, never put in a URL. */
export function PortalSignInForm() {
  const [state, action, pending] = useActionState<SignInState, FormData>(portalSignInStep, { step: "email" });

  if (state.step === "code") {
    return (
      <form action={action} className="space-y-4">
        <input type="hidden" name="email" value={state.email} />
        {state.message && <p className="text-center text-sm text-muted-foreground">{state.message}</p>}
        <div className="space-y-2">
          <Label htmlFor="code">Sign-in code</Label>
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
            autoFocus
            placeholder="6 digits"
            className="text-center font-mono text-lg tracking-[0.3em]"
          />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="trusted" className="mt-1" defaultChecked />
          <span>
            Trust this device for 30 days
            <span className="block text-xs text-muted-foreground">Leave this off on a shared or borrowed device. You will be signed out when the browser closes, or after 12 hours.</span>
          </span>
        </label>
        {state.error && <p className="text-center text-sm text-destructive" role="alert">{state.error}</p>}
        <Button type="submit" name="intent" value="verify" className="w-full" disabled={pending}>
          {pending ? "Checking" : "Sign in"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          No code?{" "}
          <button type="submit" name="intent" value="send" formNoValidate className="text-brand-gold underline">
            Send a new one
          </button>
        </p>
      </form>
    );
  }

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="intent" value="send" />
      <div className="space-y-2">
        <Label htmlFor="email">Your email</Label>
        <Input id="email" name="email" type="email" required autoComplete="email" placeholder="you@example.com" />
      </div>
      {state.error && <p className="text-center text-sm text-destructive" role="alert">{state.error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Sending" : "Email me a sign-in code"}
      </Button>
    </form>
  );
}
