"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { switchAccountDelivery } from "@/actions/admin/account-delivery";
import { Button } from "@/components/ui/button";

export function AccountDeliverySwitch({ on, server }: { on: boolean; server: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const live = on && server;
  return (
    <div className="mx-auto max-w-lg space-y-3 rounded-xl border border-border/60 p-6 text-center">
      <p className={`font-display text-2xl ${live ? "text-brand-success" : ""}`}>{live ? "On" : "Off"}</p>
      <p className="text-sm text-muted-foreground">
        {live
          ? "The Deliver card is on every paid order, except wholesale ones. Turning this off closes every open private link at once."
          : server
            ? "Read the preview below first. Turning it on adds the Deliver card to paid orders. It sends nothing by itself."
            : "Closed on the server. No order shows the Deliver card and no email can go out. We open the server side after you approve the preview, and then the button here works."}
      </p>
      <Button
        className="h-11"
        variant={live ? "outline" : "default"}
        disabled={pending || (!server && !on)}
        onClick={() =>
          start(async () => {
            const r = await switchAccountDelivery(!on);
            if (r.ok) toast.success(on ? "Turned off" : "Turned on");
            else toast.error(r.error);
            router.refresh();
          })
        }
      >
        {pending ? "Saving" : on ? "Turn off" : "Turn on"}
      </Button>
    </div>
  );
}
