"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createPromoCode } from "@/actions/admin/promo-codes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Create a new fixed-amount promo code from admin. */
export function PromoCodeForm() {
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="space-y-5"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createPromoCode({ code, amount });
          if (r.ok) {
            toast.success(`${code.trim().toUpperCase()} is live at checkout`);
            setCode("");
            setAmount("");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="promo-code">Code</Label>
          <Input
            id="promo-code"
            required
            maxLength={20}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s+/g, ""))}
            placeholder="SPRING"
            className="font-mono"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="promo-amount">Takes off ($)</Label>
          <Input
            id="promo-amount"
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="25"
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Letters, numbers or dashes. A total never goes below $1, whatever the code.
      </p>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Creating…" : "Create code"}
      </Button>
    </form>
  );
}
