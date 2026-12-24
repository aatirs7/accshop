"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveBlitz } from "@/actions/admin/payments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function BlitzSettingsForm(props: {
  enabled: boolean;
  processor: "STRIPE" | "PAYPAL";
  keyHint: string | null;
  hasWebhookSecret: boolean;
}) {
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [processor, setProcessor] = useState(props.processor);
  const [enabled, setEnabled] = useState(props.enabled);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="space-y-5"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveBlitz({ apiKey, webhookSecret, processor, enabled });
          if (r.ok) {
            toast.success("Saved");
            setApiKey("");
            setWebhookSecret("");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="blitz-key">API key</Label>
        <Input
          id="blitz-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={props.keyHint ? `Saved (${props.keyHint}). Paste a new one to replace it` : "bk_live_..."}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="blitz-secret">Webhook signing secret</Label>
        <Input
          id="blitz-secret"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={webhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
          placeholder={props.hasWebhookSecret ? "Saved. Paste a new one to replace it" : "From Blitz, under Webhooks"}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="blitz-processor">Card processor connected in Blitz</Label>
        <select
          id="blitz-processor"
          value={processor}
          onChange={(e) => setProcessor(e.target.value === "PAYPAL" ? "PAYPAL" : "STRIPE")}
          className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
        >
          <option value="STRIPE">Stripe</option>
          <option value="PAYPAL">PayPal</option>
        </select>
      </div>
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="font-medium">Card checkout on</span>
          <span className="block text-xs text-muted-foreground">
            On: buyers see one Buy now button and pay by card. Off: buyers pay with PayPal or Venmo and you confirm it by hand. The key stays saved, and card pages already open can still be paid and are recorded.
          </span>
        </span>
      </label>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
