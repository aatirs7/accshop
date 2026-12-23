"use client";

import { Suspense, useActionState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { adminLogin } from "@/actions/admin-login";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { APPROVE_PATH } from "@/lib/connector/paths";

/** Signing in on the approval page keeps what the app asked for. The server checks the address again. */
function ReturnTo() {
  const pathname = usePathname();
  const search = useSearchParams();
  return pathname === APPROVE_PATH ? <input type="hidden" name="next" value={`${pathname}?${search}`} /> : null;
}

export function AdminLoginForm() {
  const [state, action, pending] = useActionState(adminLogin, null);
  return (
    <form action={action} className="space-y-4">
      <Suspense fallback={null}>
        <ReturnTo />
      </Suspense>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="you@example.com"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
      {state?.error && (
        <p className="text-sm text-destructive">{state.error}</p>
      )}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
