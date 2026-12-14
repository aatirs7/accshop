"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { saveBuyerTiktok } from "@/actions/admin/orders";

/** Text box + save for the buyer's TikTok username on one order. */
export function BuyerTiktokForm(props: {
  orderId: string;
  orderCode: string;
  initial: string;
}) {
  const [value, setValue] = useState(props.initial);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const unchanged = value.trim() === props.initial;
  return (
    <form
      className="inline-flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const result = await saveBuyerTiktok(props.orderId, value);
          if (result.ok) {
            toast.success(value.trim() ? "TikTok username saved" : "TikTok username cleared");
            router.refresh();
          } else {
            toast.error(result.error);
          }
        });
      }}
    >
      <input
        type="text"
        value={value}
        maxLength={100}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="@username"
        onChange={(e) => setValue(e.target.value)}
        aria-label={`Buyer TikTok username for ${props.orderCode}`}
        className="h-8 w-36 rounded-md border border-input bg-transparent px-2 text-base md:text-sm"
      />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={pending || unchanged}
      >
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
