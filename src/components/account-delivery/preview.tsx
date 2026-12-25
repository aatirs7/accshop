"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AccessView, OpenedUnit } from "@/lib/account-delivery/access";
import { AccessCard, type AccessApi } from "./access-card";

/** An email exactly as it is rendered, at a computer's or a phone's width. */
export function EmailFrame({ html, title }: { html: string; title: string }) {
  const [phone, setPhone] = useState(false);
  return (
    <div className="space-y-3 text-center">
      <div className="flex justify-center gap-2">
        <Button className="h-11" variant={phone ? "outline" : "default"} onClick={() => setPhone(false)}>
          Computer
        </Button>
        <Button className="h-11" variant={phone ? "default" : "outline"} onClick={() => setPhone(true)}>
          Phone
        </Button>
      </div>
      {/* Sandboxed: the links in it show where they are and go nowhere. */}
      <iframe title={title} srcDoc={html} sandbox="" className="mx-auto block h-[860px] w-full rounded-xl border border-border/60" style={{ maxWidth: phone ? 375 : 680 }} />
    </div>
  );
}

const wait = () => new Promise((r) => setTimeout(r, 350));

/** The buyer's page with invented answers. It asks no server; any 6 digits open it. */
export function AccessDemo({ view, details, supportEmail }: { view: Extract<AccessView, { state: "open" }>; details: OpenedUnit; supportEmail: string }) {
  const [round, setRound] = useState(0);
  const api = useMemo<AccessApi>(
    () => ({
      view: async () => ({ state: "code" }),
      sendCode: async () => (await wait(), { ok: true }),
      checkCode: async () => (await wait(), view),
      open: async () => (await wait(), { ok: true, ...details }),
    }),
    [view, details],
  );
  return (
    <div className="space-y-3 text-center">
      <div className="bg-atmosphere flex justify-center rounded-xl border border-border/60 px-3 py-8">
        <AccessCard key={round} api={api} supportEmail={supportEmail} guideHref="#guide" />
      </div>
      <Button variant="ghost" className="h-11" onClick={() => setRound((n) => n + 1)}>
        Start over
      </Button>
    </div>
  );
}
