"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { assignTicketCategory, compareTicketsNow, confirmTicketStudent, openUnclearTicket, stopSend, switchDelivery, takeBackConfirmation } from "@/actions/admin/delivery";
import { Button } from "@/components/ui/button";
import type { DeliverySwitch } from "@/lib/delivery/config";
import type { Candidates } from "@/lib/delivery/confirm";

type Result = { ok: true } | { ok: false; error: string };
const LOST = { ok: false as const, error: "Couldn't reach the server. Refresh and check before trying again." };

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<Result>, said: string, after?: () => void) =>
    start(async () => {
      const r = await fn().catch(() => LOST);
      if (r.ok) {
        toast.success(said);
        after?.();
        router.refresh();
      } else toast.error(r.error);
    });
  return { pending, act };
}

export function SwitchCard({ id, title, body, server, on, needs }: { id: DeliverySwitch; title: string; body: string; server: boolean; on: boolean; needs: string | null }) {
  const { pending, act } = useAct();
  const working = server && on;
  return (
    <li className="flex flex-col items-center gap-3 rounded-xl border bg-card p-5 text-center text-sm">
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        <p className={working && !needs ? "text-brand-success" : "text-muted-foreground"}>{working ? needs ?? "On" : !server ? "Off, closed on the server" : "Off"}</p>
      </div>
      <p className="flex-1 text-muted-foreground">{body}</p>
      <Button className="h-11 w-full" variant={on ? "outline" : "default"} disabled={pending || (!server && !on)} onClick={() => act(() => switchDelivery(id, !on), on ? "Switched off" : "Switched on")}>
        {on ? "Switch off" : "Switch on"}
      </Button>
    </li>
  );
}

export function CategoryOwner({ serverId, categoryId, name, partnerId, partners }: { serverId: string; categoryId: string; name: string; partnerId: string; partners: { id: string; name: string }[] }) {
  const { pending, act } = useAct();
  return (
    <li className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <label className="block break-words font-medium" htmlFor={`cat-${categoryId}`}>
        {name}
      </label>
      <select
        id={`cat-${categoryId}`}
        value={partnerId}
        disabled={pending}
        onChange={(e) => {
          const to = e.target.value;
          act(() => assignTicketCategory(serverId, categoryId, to), "Saved");
        }}
        className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
      >
        <option value="">Nobody</option>
        {partners.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </li>
  );
}

export function CompareNow() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <Button
        className="h-11"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await compareTicketsNow().catch(() => LOST);
            setText(r.ok ? `Checked ${r.counts.checked}. ${r.counts.failed ? `Not read: ${r.counts.failed}.` : "Every one was read."}${r.counts.left_for_next ? ` Left for the next run: ${r.counts.left_for_next}.` : ""}` : r.error);
            router.refresh();
          })
        }
      >
        {pending ? "Comparing, up to a minute" : "Compare now"}
      </Button>
      {text && (
        <p role="status" className="text-sm">
          {text}
        </p>
      )}
    </div>
  );
}

/** One unclear ticket: read it live, see who has access, say who the student is. */
export function UnclearTicket({ serverId, channelId, name, reason }: { serverId: string; channelId: string; name: string; reason: string }) {
  const { pending, act } = useAct();
  const [loading, start] = useTransition();
  const [c, setC] = useState<Candidates | null>(null);
  const [who, setWho] = useState<string | null>(null);
  const load = () =>
    start(async () => {
      setWho(null);
      setC(await openUnclearTicket(serverId, channelId).catch(() => LOST));
    });
  return (
    <li className="space-y-3 rounded-xl border bg-card p-4 text-center text-sm">
      <div>
        <p className="break-words font-medium">{name}</p>
        <p className="text-muted-foreground">{c?.ok ? c.ticket.reason : reason}</p>
      </div>
      {!c && (
        <Button variant="outline" className="h-11" disabled={loading} onClick={load}>
          {loading ? "Reading the ticket" : "Choose the student"}
        </Button>
      )}
      {c && !c.ok && (
        <>
          <p role="alert" className="text-brand-warning">
            {c.error}
          </p>
          <Button variant="outline" className="h-11" disabled={loading} onClick={load}>
            Read it again
          </Button>
        </>
      )}
      {c?.ok && c.ticket.state !== "confirm" && <p className="text-brand-success">This ticket doesn&apos;t need you right now.</p>}
      {c?.ok && c.ticket.state === "confirm" && (
        <fieldset className="space-y-2">
          <legend className="mx-auto pb-2 text-muted-foreground">Who is the student in this ticket?</legend>
          {c.ticket.people.length === 0 && <p>Nobody outside the team has access of their own to this ticket.</p>}
          {c.ticket.people.map((p) => (
            <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border p-3 text-left has-checked:border-brand-gold">
              <input type="radio" name={`who-${channelId}`} value={p.id} checked={who === p.id} onChange={() => setWho(p.id)} className="size-4 accent-current" />
              <span className="min-w-0">
                <span className="block break-words font-medium">
                  {p.name} <span className="font-normal text-muted-foreground">@{p.username}</span>
                </span>
                <span className="block break-all font-mono text-xs text-muted-foreground">Discord ID {p.id}</span>
              </span>
            </label>
          ))}
          {c.ticket.people.length > 0 && (
            <Button
              className="h-11 w-full"
              disabled={!who || pending}
              onClick={() => act(() => confirmTicketStudent({ serverId, channelId, discordUserId: who!, evidenceHash: c.ticket.evidenceHash }), "Confirmed", () => setC(null))}
            >
              This is the student
            </Button>
          )}
        </fieldset>
      )}
    </li>
  );
}

/** Two presses for anything that takes something away. */
export function TakeBack({ id, kind }: { id: string; kind: "confirmation" | "send" }) {
  const { pending, act } = useAct();
  const [asking, setAsking] = useState(false);
  const verb = kind === "send" ? "Stop this link" : "Take it back";
  if (!asking)
    return (
      <Button variant="ghost" className="h-11 text-muted-foreground" onClick={() => setAsking(true)}>
        {verb}
      </Button>
    );
  return (
    <span className="flex flex-wrap justify-center gap-2">
      <Button variant="ghost" className="h-11" disabled={pending} onClick={() => setAsking(false)}>
        Keep it
      </Button>
      <Button
        variant="destructive"
        className="h-11"
        disabled={pending}
        onClick={() => act(() => (kind === "send" ? stopSend(id) : takeBackConfirmation(id)), kind === "send" ? "Stopped" : "Taken back", () => setAsking(false))}
      >
        Yes, {verb.toLowerCase()}
      </Button>
    </span>
  );
}
