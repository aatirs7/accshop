"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { SendView } from "@/lib/delivery/distributions";
import type { SendState } from "@/lib/delivery/state";
import { cn } from "@/lib/utils";

const at = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const TITLE: Record<SendState, string> = {
  selected: "Checking whether it was sent",
  notifying: "Checking whether it was sent",
  notified: "Student notified",
  claimed: "Opened by the student",
  failed: "The message was not sent",
  expired: "Not opened in time",
  revoked: "Stopped",
};
const TONE: Partial<Record<SendState, string>> = { notified: "text-brand-gold", claimed: "text-brand-success", failed: "text-brand-warning", expired: "text-brand-warning" };

function explain(s: SendView, replaced: boolean): string {
  if (replaced && s.state !== "failed") return "This unit was replaced, so its link does not open any more. Send the replacement instead.";
  switch (s.state) {
    case "selected":
    case "notifying":
      return "Discord did not answer in time. The student may already have the message, so don't send anything by hand yet.";
    case "notified":
      return `Discord posted the message. The student can open the unit until ${at(s.expiresAt)}. It counts as distributed once they do.`;
    case "claimed":
      return `${s.claimedName} opened it on ${at(s.claimedAt!)}. The unit is distributed. Your team can't open its details any more, and ACCSHOPP can still help.`;
    case "failed":
      return "The student was not told and nothing was used up. Choose a ticket to send it again.";
    case "expired":
      return "The student did not open it within 72 hours. Choose a ticket to send it again.";
    case "revoked":
      if (!s.claimedAt && (s.endedReason === "evidence_changed" || s.endedReason?.startsWith("confirm"))) return "Who this ticket belongs to is no longer confirmed, so the link was stopped. ACCSHOPP can confirm the student again.";
      return s.claimedAt ? "The student opened it before it was stopped, so it stays with them in your records." : "The link does not open any more. Choose a ticket to send it again.";
  }
}

/** Where one send stands, in three steps, with the only two things a member can do about it. */
export function SendStatus({ send: s, replaced = false, stop, check }: { send: SendView; replaced?: boolean; stop?: (id: string) => Promise<{ ok: boolean; error?: string }>; check?: (id: string) => Promise<{ ok: boolean; error?: string }> }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: (id: string) => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn(s.id).catch(() => ({ ok: false, error: "Couldn't reach the server. Try again." }));
      setNote(r.ok ? null : r.error ?? null);
      setAsking(false);
    });
  const open = !replaced && ["selected", "notifying", "notified", "claimed"].includes(s.state);
  const steps = [
    { label: "Student chosen", at: s.createdAt },
    { label: "Notified", at: s.notifiedAt },
    { label: "Opened", at: s.claimedAt },
  ];
  return (
    <section aria-label="Where this unit stands" className="space-y-5 rounded-xl border border-border/60 bg-card p-5 text-center sm:p-6">
      <div>
        <h2 className={cn("font-display text-2xl font-medium", replaced ? "text-muted-foreground" : TONE[s.state])}>{TITLE[s.state]}</h2>
        <p className="mt-1 break-words text-sm">
          <span className="font-medium">{s.student}</span>
          <span className="text-muted-foreground">
            {" "}
            in {s.ticket}, Discord ID ends in {s.idEnd}
          </span>
        </p>
      </div>
      <ol className="grid grid-cols-3 gap-2 text-xs">
        {steps.map((x) => (
          <li key={x.label} className="space-y-1">
            <span aria-hidden className={cn("mx-auto block h-1 rounded-full", x.at ? "bg-brand-gold" : "bg-muted")} />
            <span className={cn("block font-medium", !x.at && "text-muted-foreground")}>{x.label}</span>
            <span className="block text-muted-foreground">{x.at ? at(x.at) : "Not yet"}</span>
          </li>
        ))}
      </ol>
      <p className="mx-auto max-w-md text-sm text-muted-foreground">{explain(s, replaced)}</p>
      {open && (check || stop) && (
        <div className="flex flex-wrap justify-center gap-2">
          {(s.state === "notifying" || s.state === "selected") && check && (
            <Button className="h-11" disabled={pending} onClick={() => run(check)}>
              Check now
            </Button>
          )}
          {stop &&
            (asking ? (
              <div role="group" aria-label="Stop this link" className="w-full space-y-3 rounded-lg border border-destructive/40 p-4">
                <p className="text-sm">
                  {s.state === "claimed" ? `${s.student} has already seen the details. Stopping only prevents opening them again.` : `${s.student} will not be able to open this unit. You can then send it again.`}
                </p>
                <div className="flex justify-center gap-2">
                  <Button variant="ghost" className="h-11" disabled={pending} onClick={() => setAsking(false)}>
                    Keep it
                  </Button>
                  <Button variant="destructive" className="h-11" disabled={pending} onClick={() => run(stop)}>
                    Stop the link
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="ghost" className="h-11 text-muted-foreground" disabled={pending} onClick={() => setAsking(true)}>
                Stop this link
              </Button>
            ))}
        </div>
      )}
      {note && (
        <p role="status" className="text-sm text-brand-warning">
          {note}
        </p>
      )}
    </section>
  );
}

/** Earlier sends of the same unit, one line each. */
export function SendHistory({ sends }: { sends: SendView[] }) {
  if (!sends.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-center text-xs uppercase tracking-wider text-muted-foreground">Earlier</h2>
      <ul className="space-y-2">
        {sends.map((s) => (
          <li key={s.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-xl border border-border/60 p-4 text-sm">
            <span className="min-w-0 break-words font-medium">{s.student}</span>
            <span className={TONE[s.state] ?? "text-muted-foreground"}>{TITLE[s.state]}</span>
            <span className="w-full text-xs text-muted-foreground">
              Sent by {s.sentBy}, {at(s.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
