"use client";

import { useMemo, useState } from "react";
import { ClaimCard } from "@/components/delivery/claim-card";
import { SendStatus } from "@/components/delivery/send-status";
import { TicketPicker, type PickerActions } from "@/components/delivery/ticket-picker";
import { Button } from "@/components/ui/button";
import type { ClaimState } from "@/lib/delivery/claim-text";
import type { OpenResult } from "@/lib/delivery/claims";
import type { SendView, TicketOption } from "@/lib/delivery/distributions";
import { NOTICE_BUTTON, noticeText } from "@/lib/delivery/notice-text";
import type { SendState } from "@/lib/delivery/state";

/**
 * The owner's walk through the whole flow. The parts are the real ones; the
 * people, tickets and details are invented, and the actions handed to the
 * parts only change this page. No server action or route is called.
 */
const HOUR = 3_600_000;
const PARTNER = "Sample Academy";
const ID = "300000000000000501";

const TICKETS: Omit<TicketOption, "openedAt">[] = [
  { channelId: "1", ticket: "ticket-sam", student: "Sam Sample", username: "sam.sample", idEnd: "0501", canPick: true, note: null, otherUnits: 0, sameAsOriginal: false },
  { channelId: "2", ticket: "ticket-kim", student: "Kim Example", username: "kim.example", idEnd: "0502", canPick: true, note: null, otherUnits: 1, sameAsOriginal: false },
  { channelId: "3", ticket: "ticket-pat", student: "Pat Invented", username: "pat.invented", idEnd: null, canPick: false, note: "ACCSHOPP needs to confirm this student first.", otherUnits: 0, sameAsOriginal: false },
  { channelId: "4", ticket: "ticket-lee", student: "Lee Madeup", username: "lee.madeup", idEnd: null, canPick: false, note: "This student left the server. They need to come back and open a new ticket.", otherUnits: 0, sameAsOriginal: false },
];

const CLAIM_STATES: [ClaimState, string][] = [
  ["signin", "First visit"],
  ["ready", "Right student"],
  ["claimed", "Already opened"],
  ["wrong", "Wrong account"],
  ["left", "Left the server"],
  ["expired", "Expired"],
  ["ended", "Stopped"],
  ["closed", "24 hours over"],
  ["busy", "Discord not answering"],
  ["limit", "Too many openings"],
  ["unavailable", "Not available"],
  ["invalid", "Broken link"],
];
const SEND_STATES: [SendState, string][] = [
  ["notified", "Notified"],
  ["claimed", "Opened"],
  ["notifying", "Not sure it was sent"],
  ["failed", "Not sent"],
  ["expired", "Not opened in time"],
  ["revoked", "Stopped"],
];

function Choices<T extends string>({ label, options, value, onChange }: { label: string; options: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap justify-center gap-2">
      {options.map(([v, text]) => (
        <Button key={v} variant={v === value ? "default" : "outline"} className="h-11" aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}
        </Button>
      ))}
    </div>
  );
}

function Step({ n, title, body, children }: { n: number; title: string; body: string; children: React.ReactNode }) {
  return (
    <section className="space-y-5 border-t border-border/60 pt-8">
      <div className="text-center">
        <h2 className="font-display text-2xl font-medium">
          {n}. {title}
        </h2>
        <p className="mx-auto mt-1 max-w-xl text-sm text-muted-foreground">{body}</p>
      </div>
      {children}
    </section>
  );
}

export function DeliveryPreview({ now, demo }: { now: string; demo: Extract<OpenResult, { ok: true }> }) {
  const [ticket, setTicket] = useState(TICKETS[0]);
  const [sent, setSent] = useState(false);
  const [state, setState] = useState<SendState>("notified");
  const [claim, setClaim] = useState<ClaimState>("signin");
  const base = Date.parse(now);
  const at = (h: number) => new Date(base + h * HOUR).toISOString();

  const actions = useMemo<PickerActions>(
    () => ({
      find: async ({ q }) => {
        const text = (q ?? "").trim().toLowerCase();
        const tickets = TICKETS.filter((t) => `${t.ticket} ${t.student}`.toLowerCase().includes(text)).map((t, i) => ({ ...t, openedAt: new Date(base - (i + 1) * 20 * HOUR).toISOString() }));
        return { ok: true, tickets, total: tickets.length, page: 1, pages: 1 };
      },
      send: async ({ channelId }) => {
        setTicket(TICKETS.find((t) => t.channelId === channelId) ?? TICKETS[0]);
        return { ok: true, id: "preview", state: "notified" };
      },
      done: () => {
        setSent(true);
        setState("notified");
        setClaim("signin");
      },
    }),
    [base],
  );

  const opened = state === "claimed";
  const send: SendView = {
    id: "preview",
    state,
    student: ticket.student!,
    idEnd: ticket.idEnd!,
    ticket: ticket.ticket,
    sentBy: "Ana Sample",
    createdAt: at(0),
    notifiedAt: state === "notifying" || state === "failed" ? null : at(0),
    expiresAt: at(72),
    claimedAt: opened ? at(2) : null,
    claimedName: opened ? ticket.student : null,
    accessEndsAt: opened ? at(26) : null,
    endedAt: null,
    endedReason: null,
    problem: null,
  };
  const [mention, ...rest] = noticeText(PARTNER, ID).split("\n");

  return (
    <div className="space-y-10">
      <Step n={1} title="Your partner chooses the ticket" body="From Distribute on a received unit. They see only their own team's open tickets, and check the person before anything is sent. Try it: nothing leaves this page.">
        <div className="mx-auto max-w-xl space-y-4">
          <TicketPicker slotId="preview" unitLabel="WS-SAMPLE1, unit 3" replacement={false} actions={actions} />
          {sent && (
            <p role="status" className="rounded-lg border border-brand-success/50 p-3 text-center text-sm text-brand-success">
              Sent to {ticket.student} in this preview only. Carry on below.
            </p>
          )}
        </div>
      </Step>

      <Step n={2} title="One message in the ticket" body="Everyone in the ticket can read it, so it never says what is inside.">
        <div className="mx-auto max-w-xl rounded-xl border border-border/60 bg-card p-4 text-left text-sm">
          <p className="font-medium">
            ACCSHOPP Support <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">bot</span>
          </p>
          <p className="mt-2">
            <span className="rounded bg-brand-gold/15 px-1 text-brand-gold">@{ticket.student}</span> {mention.replace(`<@${ID}> `, "").replaceAll("**", "")}
          </p>
          {rest.map((l) => (
            <p key={l}>{l}</p>
          ))}
          <span className="mt-3 inline-flex min-h-9 items-center rounded-md border border-border px-3 font-medium">{NOTICE_BUTTON}</span>
        </div>
      </Step>

      <Step n={3} title="What the student sees" body="Choose a situation to see its page. The details at the end are invented.">
        <Choices label="Claim page" options={CLAIM_STATES} value={claim} onChange={setClaim} />
        <div className="flex justify-center">
          <ClaimCard key={claim} state={claim} partnerName={claim === "invalid" ? null : PARTNER} until={claim === "ready" ? at(72) : claim === "claimed" ? at(24) : null} token="preview" demo={{ result: { ...demo, accessEndsAt: at(24) }, signIn: () => setClaim("ready") }} />
        </div>
      </Step>

      <Step n={4} title="What your partner sees afterwards" body="Notified and distributed are two different things. A unit counts as distributed only once the student opened it.">
        <Choices label="Where the send stands" options={SEND_STATES} value={state} onChange={setState} />
        <div className="mx-auto max-w-xl">
          <SendStatus key={state} send={send} stop={async () => (setState("revoked"), { ok: true })} check={async () => (setState("notified"), { ok: true })} />
        </div>
      </Step>
    </div>
  );
}
