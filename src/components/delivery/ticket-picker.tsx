"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SendOutcome, TicketList, TicketOption } from "@/lib/delivery/distributions";

export type PickerActions = {
  find: (input: { slotId: string; q?: string; page?: number }) => Promise<TicketList>;
  send: (input: { slotId: string; channelId: string; idEnd: string; requestKey: string; severalOk: boolean; differentOk: boolean }) => Promise<SendOutcome>;
  /** After a send was made, whatever became of its notice. */
  done: () => void;
};

const day = (iso: string) => (Date.parse(iso) > 0 ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) : null);
const plural = (n: number) => (n === 1 ? "1 other unit" : `${n} other units`);

/** Pick the student's open ticket, check the person, confirm once. Used by the portal and, with invented tickets, by the owner's preview. */
export function TicketPicker({ slotId, unitLabel, replacement, actions }: { slotId: string; unitLabel: string; replacement: boolean; actions: PickerActions }) {
  const { find } = actions;
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const [list, setList] = useState<TicketList | null>(null);
  const [picked, setPicked] = useState<TicketOption | null>(null);
  const [loading, start] = useTransition();
  const turn = useRef(0);

  const load = useCallback(
    (text: string, page: number) => {
      const mine = ++turn.current;
      setAsked(text);
      start(async () => {
        const r = await find({ slotId, q: text, page }).catch(() => ({ ok: false as const, error: "Couldn't reach the server. Check your connection and try again." }));
        if (mine === turn.current) setList(r);
      });
    },
    [find, slotId],
  );
  const first = useRef(false);
  useEffect(() => {
    if (first.current) return;
    first.current = true;
    load("", 1);
  }, [load]);

  return (
    <div className="space-y-4">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          load(q, 1);
        }}
      >
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Student or ticket name" aria-label="Search tickets" className="h-11 flex-1" maxLength={80} />
        <Button type="submit" variant="outline" className="h-11 px-4" disabled={loading}>
          Search
        </Button>
      </form>

      <div aria-live="polite" aria-busy={loading} className="space-y-2">
        {loading && <p className="py-8 text-center text-sm text-muted-foreground">Checking open tickets with Discord</p>}
        {!loading && list && !list.ok && (
          <div className="space-y-3 rounded-xl border border-dashed p-6 text-center text-sm">
            <p>{list.error}</p>
            <Button variant="outline" className="h-11" onClick={() => load(asked, 1)}>
              Try again
            </Button>
          </div>
        )}
        {!loading && list?.ok && list.tickets.length === 0 && (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {asked ? "No open ticket matches that. Search by the ticket's name if the student's name isn't found." : "Your team has no open tickets right now."}
          </p>
        )}
        {!loading && list?.ok && list.tickets.length > 0 && (
          <ul className="space-y-2">
            {list.tickets.map((t) => (
              <li key={t.channelId}>
                <button
                  type="button"
                  disabled={!t.canPick}
                  onClick={() => setPicked(t)}
                  className="flex min-h-16 w-full items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-4 text-left text-sm outline-none transition-colors enabled:hover:border-brand-gold/60 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default disabled:bg-transparent"
                >
                  <span className="min-w-0 space-y-0.5">
                    <span className="block break-words font-medium">
                      {t.student ?? "Student not clear"}
                      {t.username && <span className="font-normal text-muted-foreground"> @{t.username}</span>}
                    </span>
                    <span className="block break-words text-muted-foreground">
                      {t.ticket}
                      {day(t.openedAt) && `, opened ${day(t.openedAt)}`}
                    </span>
                    {t.note && <span className="block text-brand-warning">{t.note}</span>}
                    {(t.sameAsOriginal || t.otherUnits > 0) && (
                      <span className="flex flex-wrap gap-1.5 pt-1">
                        {t.sameAsOriginal && (
                          <Badge variant="outline" className="border-brand-success/50 text-brand-success">
                            Had the original unit
                          </Badge>
                        )}
                        {t.otherUnits > 0 && <Badge variant="outline">Has {plural(t.otherUnits)}</Badge>}
                      </span>
                    )}
                  </span>
                  {t.canPick && <span className="shrink-0 font-medium text-brand-gold">Choose</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {!loading && list?.ok && list.pages > 1 && (
          <nav aria-label="Pages" className="flex items-center justify-center gap-4 pt-1 text-sm">
            <Button variant="ghost" className="h-11" disabled={list.page <= 1} onClick={() => load(asked, list.page - 1)}>
              Newer
            </Button>
            <span className="text-muted-foreground">
              {list.page} of {list.pages}
            </span>
            <Button variant="ghost" className="h-11" disabled={list.page >= list.pages} onClick={() => load(asked, list.page + 1)}>
              Older
            </Button>
          </nav>
        )}
      </div>
      {picked && <Confirm key={picked.channelId} ticket={picked} slotId={slotId} unitLabel={unitLabel} replacement={replacement} actions={actions} close={() => setPicked(null)} />}
    </div>
  );
}

function Confirm({ ticket: t, slotId, unitLabel, replacement, actions, close }: { ticket: TicketOption; slotId: string; unitLabel: string; replacement: boolean; actions: PickerActions; close: () => void }) {
  // One key per confirmation, so a double press or a retry is the same send.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [several, setSeveral] = useState(t.otherUnits > 0);
  const [different, setDifferent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const send = () =>
    start(async () => {
      setError(null);
      const r = await actions
        .send({ slotId, channelId: t.channelId, idEnd: t.idEnd ?? "", requestKey, severalOk: several, differentOk: different })
        .catch(() => ({ ok: false as const, error: "Couldn't reach the server. Press again to check: it will not be sent twice." }));
      if (r.ok) {
        close();
        actions.done();
      } else if ("ask" in r && r.ask === "several") setSeveral(true);
      else if ("ask" in r && r.ask === "different") setDifferent(true);
      else setError(r.error);
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send this unit to {t.student}?</DialogTitle>
          <DialogDescription>They get one message in their ticket with a button. Only this Discord account can open the unit.</DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 rounded-lg border border-border/60 p-4 text-sm">
          {(
            [
              ["Unit", unitLabel],
              ["Student", `${t.student}${t.username ? ` (@${t.username})` : ""}`],
              ["Discord ID ends in", t.idEnd],
              ["Ticket", t.ticket],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words text-right font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {different && (
          <p role="alert" className="rounded-lg border border-brand-warning/50 p-3 text-sm text-brand-warning">
            This unit replaces one that another student opened. Send it to {t.student} only if that is right.
          </p>
        )}
        {several && (
          <p role="alert" className="rounded-lg border border-brand-warning/50 p-3 text-sm text-brand-warning">
            {t.student} already has {t.otherUnits > 0 ? plural(t.otherUnits) : "another unit"} from your team{replacement && t.sameAsOriginal ? ", including the one this replaces" : ""}.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" className="h-11" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button className="h-11" onClick={send} disabled={pending}>
            {pending ? "Sending" : several || different ? "Yes, confirm and notify" : "Confirm and notify"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
