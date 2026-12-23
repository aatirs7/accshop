"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CLAIM_OPENABLE, CLAIM_SIGN_IN, CLAIM_TEXT, type ClaimState } from "@/lib/delivery/claim-text";
import type { OpenResult } from "@/lib/delivery/claims";

/** The details hide themselves again after this long, as they do for partners. */
const HIDE_AFTER_MS = 5 * 60 * 1000;
const when = (iso: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

type Shown = Extract<OpenResult, { ok: true }>;

/**
 * The student's page. It never arrives with a value in it: the details come
 * only from pressing the button, live in this component's memory, and go away
 * on hide, after 5 minutes or on leaving. `demo` is the owner's preview, which
 * shows invented details and asks the server for nothing.
 */
export function ClaimCard({ state: initial, partnerName, until, token, note, demo }: { state: ClaimState; partnerName: string | null; until: string | null; token: string; note?: string | null; demo?: { result: Shown; signIn: () => void } }) {
  const [state, setState] = useState(initial);
  const [shown, setShown] = useState<Shown | null>(null);
  const [end, setEnd] = useState(until);
  const [busy, setBusy] = useState(false);
  // Times are written in the reader's own clock, so only once the page is in their browser.
  const [here, setHere] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setHere(true));
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(null), HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [shown]);

  // Counts up on every ask and on leaving, so a late answer is dropped.
  const turn = useRef(0);
  useEffect(() => {
    const leave = () => {
      turn.current++;
      flushSync(() => setShown(null));
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const open = async () => {
    if (busy) return;
    const mine = ++turn.current;
    setBusy(true);
    let r: OpenResult;
    if (demo) r = demo.result;
    else {
      try {
        const res = await fetch("/api/claim/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), cache: "no-store" });
        r = res.ok ? ((await res.json()) as OpenResult) : { ok: false, state: "unavailable" };
      } catch {
        r = { ok: false, state: "busy" };
      }
    }
    setBusy(false);
    if (mine !== turn.current) return;
    if (r.ok) {
      setShown(r);
      setEnd(r.accessEndsAt);
      setState("claimed");
    } else setState(r.state);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Couldn't copy. Select the text instead.");
    }
  };

  const text = shown ? { title: "Your details", body: "Save them somewhere safe now. Never post them in the ticket." } : CLAIM_TEXT[state];
  return (
    <section aria-live="polite" className="w-full max-w-md rounded-2xl border border-brand-gold/40 bg-card/80 p-6 text-center sm:p-9">
      <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
        {partnerName ? (
          <>
            {partnerName} <span aria-label="and">×</span> ACCSHOPP
          </>
        ) : (
          "ACCSHOPP"
        )}
      </p>
      <h1 className="mt-4 text-balance font-display text-3xl font-medium text-brand-gold">{text.title}</h1>
      <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">{text.body}</p>
      {note && !shown && (
        <p role="status" className="mt-4 rounded-lg border border-brand-warning/50 p-3 text-sm text-brand-warning">
          {note}
        </p>
      )}

      {CLAIM_SIGN_IN.includes(state) && (
        <form action="/api/claim/start" method="post" className="mt-7" onSubmit={
            demo
              ? (e) => {
                  e.preventDefault();
                  demo.signIn();
                }
              : undefined
          }>
          <input type="hidden" name="token" value={token} />
          <Button type="submit" className="h-12 w-full text-base">
            {state === "wrong" ? "Use another Discord account" : "Sign in with Discord"}
          </Button>
          {state === "wrong" && <p className="mt-3 text-xs text-muted-foreground">Switch accounts in Discord first if it signs you in with the same one again.</p>}
        </form>
      )}

      {shown && (
        <div className="mt-7 space-y-4 text-left">
          {shown.fields.map((f) => (
            <div key={f.field}>
              <p className="text-xs uppercase tracking-wider text-muted-foreground">{f.label}</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border border-border/60 bg-background px-3 py-2.5 font-mono text-sm">{f.value}</code>
                <Button variant="outline" className="h-11" aria-label={`Copy ${f.label}`} onClick={() => copy(f.value)}>
                  Copy
                </Button>
              </div>
            </div>
          ))}
          <div className="rounded-lg border border-border/60 bg-brand-raised/40 p-4">
            <p className="text-center text-xs uppercase tracking-wider text-muted-foreground">How to sign in</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
              {shown.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {CLAIM_OPENABLE.includes(state) && (
        <Button className="mt-7 h-12 w-full text-base" variant={shown ? "outline" : "default"} disabled={busy} onClick={() => (shown ? setShown(null) : open())}>
          {shown ? "Hide details" : busy ? "Opening" : state === "busy" ? "Try again" : state === "claimed" ? "Show my details again" : "Show my details"}
        </Button>
      )}
      {here && end && (state === "ready" || state === "claimed") && (
        <p className="mt-3 text-xs text-muted-foreground">
          {state === "ready" ? `Open it before ${when(end)}.` : `You can open it again until ${when(end)}.`}
          {shown && " The details hide by themselves after 5 minutes."}
        </p>
      )}
    </section>
  );
}
