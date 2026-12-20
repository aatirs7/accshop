"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setPartnerBrandAction } from "@/actions/admin/portal";
import { PORTAL_ACCENTS, type PortalAccent } from "@/lib/portal/brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Owner sets how the portal names and colours this organization. */
export function PartnerBrand(props: { partnerId: string; businessName: string; displayName: string; accent: PortalAccent }) {
  const [name, setName] = useState(props.displayName === props.businessName ? "" : props.displayName);
  const [accent, setAccent] = useState<PortalAccent>(props.accent);
  const [pending, start] = useTransition();

  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Name shown in their portal</span>
        <Input value={name} maxLength={60} placeholder={props.businessName} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="space-y-1 text-sm">
        <span className="font-medium">Accent colour</span>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(PORTAL_ACCENTS) as PortalAccent[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setAccent(k)}
              aria-pressed={accent === k}
              className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${accent === k ? "border-foreground" : "border-border/60"}`}
            >
              <span
                className="size-3 rounded-full bg-brand-gold"
                style={PORTAL_ACCENTS[k].value ? ({ "--brand-gold": PORTAL_ACCENTS[k].value } as React.CSSProperties) : undefined}
              />
              {PORTAL_ACCENTS[k].label}
            </button>
          ))}
        </div>
      </div>
      <Button
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await setPartnerBrandAction(props.partnerId, name, accent);
            if (r.ok) toast.success("Portal look saved");
            else toast.error(r.error);
          })
        }
      >
        Save look
      </Button>
    </div>
  );
}
