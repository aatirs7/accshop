"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import type { AccessView, CodeRequest, OpenUnitResult, OpenedUnit } from "@/lib/account-delivery/access";
import { ACCESS_NOTE, CLOSED, type AccessNote } from "@/lib/account-delivery/access-text";

/** Shown details hide themselves again after this long. */
const HIDE_AFTER_MS = 5 * 60 * 1000;

type CodeAnswer = AccessView | { ok: false; reason: "invalid" | "ended" | "expired" | "wrong" };
/** What the page asks for. The owner's preview answers with invented data and asks no server. */
export type AccessApi = {
  view: () => Promise<AccessView>;
  sendCode: () => Promise<CodeRequest>;
  checkCode: (code: string) => Promise<CodeAnswer>;
  open: (unit: string) => Promise<OpenUnitResult>;
};

function serverApi(token: string): AccessApi {
  const ask = async <T,>(body: Record<string, string>): Promise<T> => {
    const res = await fetch("/api/account-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, ...body }), cache: "no-store", referrerPolicy: "no-referrer" });
    if (!res.ok) throw new Error("no answer");
    return (await res.json()) as T;
  };
  return {
    view: () => ask({ step: "view" }),
    sendCode: () => ask({ step: "send_code" }),
    checkCode: (code) => ask({ step: "check_code", code }),
    open: (unit) => ask({ step: "open", unit }),
  };
}

/** The buyer's private page. The link sits after "#", so it is read here and never by the server's address. */
export function AccessPage({ supportEmail }: { supportEmail: string }) {
  const [api, setApi] = useState<AccessApi | null>(null);
  useEffect(() => {
    const read = () => setApi(serverApi(window.location.hash.slice(1)));
    const t = setTimeout(read);
    window.addEventListener("hashchange", read);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", read);
    };
  }, []);
  return api ? <AccessCard key={apiKey(api)} api={api} supportEmail={supportEmail} guideHref="/warm-up-guide" /> : <Frame title="One moment" />;
}

const keys = new WeakMap<AccessApi, number>();
let made = 0;
const apiKey = (api: AccessApi) => keys.get(api) ?? (keys.set(api, ++made), made);

function Frame({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <section className="w-full max-w-md rounded-2xl border border-brand-gold/40 bg-card/80 p-6 text-center sm:p-9">
      <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">ACCSHOPP</p>
      <h1 className="mt-4 text-balance font-display text-3xl font-medium text-brand-gold">{title}</h1>
      {children}
    </section>
  );
}

export function AccessCard({ api, supportEmail, guideHref }: { api: AccessApi; supportEmail: string; guideHref: string }) {
  const [view, setView] = useState<AccessView | null>(null);
  const [note, setNote] = useState<AccessNote | null>(null);
  const [asked, setAsked] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<{ unit: string; details: OpenedUnit } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // Counts up on every ask and on leaving, so a late answer never puts details back on screen.
  const turn = useRef(0);

  const load = useCallback(async () => {
    try {
      setView(await api.view());
      setNote(null);
    } catch {
      setNote("offline");
    }
  }, [api]);
  useEffect(() => {
    const t = setTimeout(load);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(null), HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [shown]);
  useEffect(() => {
    const leave = () => {
      turn.current++;
      flushSync(() => setShown(null));
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const run = async (fn: (current: () => boolean) => Promise<void>) => {
    if (busy) return;
    const mine = ++turn.current;
    setBusy(true);
    setNote(null);
    try {
      await fn(() => mine === turn.current);
    } catch {
      setNote("offline");
    }
    setBusy(false);
  };
  const closed = (reason: string): reason is keyof typeof CLOSED => reason in CLOSED;

  const sendCode = () =>
    run(async () => {
      const r = await api.sendCode();
      if (r.ok) {
        setAsked(true);
        setCode("");
        setNote("sent");
      } else if (closed(r.reason)) setView({ state: r.reason });
      else setNote(r.reason as AccessNote);
    });
  const checkCode = () =>
    run(async () => {
      const r = await api.checkCode(code);
      if ("state" in r) {
        setCode("");
        setAsked(false);
        setView(r);
      } else if (closed(r.reason)) setView({ state: r.reason });
      else setNote("wrong");
    });
  const open = (unit: string) =>
    run(async (current) => {
      const r = await api.open(unit);
      if (!current()) return;
      if (r.ok) setShown({ unit, details: r });
      else if (r.reason === "code") {
        setView({ state: "code" });
        setNote("locked");
      } else if (closed(r.reason)) setView({ state: r.reason });
      else if (r.reason === "replaced") await load();
      else setNote(r.reason === "limit" ? "limit" : "unavailable");
    });
  const copy = async (field: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(field);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  };

  const help = (
    <p className="mt-6 text-xs text-muted-foreground">
      Need help? Write to{" "}
      <a href={`mailto:${supportEmail}`} className="text-brand-gold underline">
        {supportEmail}
      </a>
      . We never ask for your password or code.
    </p>
  );
  const status = note && (
    <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${note === "sent" ? "border-brand-success/50 text-brand-success" : "border-brand-warning/50 text-brand-warning"}`}>
      {ACCESS_NOTE[note]}
    </p>
  );

  if (!view)
    return (
      <Frame title={note ? "No connection" : "One moment"}>
        {status}
        {note && (
          <Button className="mt-6 h-12 w-full text-base" onClick={load}>
            Try again
          </Button>
        )}
      </Frame>
    );

  if (view.state === "code")
    return (
      <Frame title="Your private page">
        <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">
          {asked ? "Enter the 6 digit code we just emailed you." : "First we make sure it is you. We email a 6 digit code to the address on your order."}
        </p>
        {status}
        {asked && (
          <form
            className="mt-6"
            onSubmit={(e) => {
              e.preventDefault();
              checkCode();
            }}
          >
            <label htmlFor="access-code" className="sr-only">
              6 digit code
            </label>
            <input
              id="access-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              placeholder="000000"
              className="h-14 w-full rounded-md border border-input bg-background text-center font-mono text-2xl tracking-[0.4em] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            <Button type="submit" className="mt-3 h-12 w-full text-base" disabled={busy || code.length !== 6}>
              {busy ? "One moment" : "Open my page"}
            </Button>
          </form>
        )}
        <Button className={asked ? "mt-2 h-11 w-full" : "mt-7 h-12 w-full text-base"} variant={asked ? "ghost" : "default"} disabled={busy} onClick={sendCode}>
          {asked ? "Send another code" : busy ? "Sending" : "Email me the code"}
        </Button>
        {help}
      </Frame>
    );

  if (view.state !== "open")
    return (
      <Frame title={CLOSED[view.state].title}>
        <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">{CLOSED[view.state].body}</p>
        {help}
      </Frame>
    );

  return (
    <Frame title={view.units.length === 1 ? "Your account" : "Your accounts"}>
      <p className="mt-3 text-sm text-muted-foreground">{view.product}</p>
      <p className="mt-1 font-mono text-sm tracking-[0.12em]">{view.orderCode}</p>
      {status}
      <ul className="mt-6 space-y-4">
        {view.units.map((u) => {
          const on = shown?.unit === u.id ? shown.details : null;
          return (
            <li key={u.id} className="rounded-xl border border-border/60 bg-background/40 p-4">
              <p className="font-medium">{u.label}</p>
              <p className="mt-1 text-xs text-muted-foreground">{u.warranty}</p>
              {on && (
                <div className="mt-4 space-y-4 text-left">
                  {on.fields.map((f) => (
                    <div key={f.field}>
                      <p className="text-xs uppercase tracking-wider text-muted-foreground">{f.label}</p>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="min-w-0 flex-1 break-all rounded-md border border-border/60 bg-background px-3 py-2.5 font-mono text-sm">{f.value}</code>
                        <Button variant="outline" className="h-11 w-20" aria-label={`Copy ${f.label}`} onClick={() => copy(f.field, f.value)}>
                          {copied === f.field ? "Copied" : "Copy"}
                        </Button>
                      </div>
                    </div>
                  ))}
                  <div className="rounded-lg border border-border/60 bg-brand-raised/40 p-4">
                    <p className="text-center text-xs uppercase tracking-wider text-muted-foreground">How to sign in</p>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                      {on.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                  </div>
                </div>
              )}
              {u.state === "ready" ? (
                <Button className="mt-4 h-12 w-full text-base" variant={on ? "outline" : "default"} disabled={busy} onClick={() => (on ? setShown(null) : open(u.id))}>
                  {on ? "Hide details" : busy ? "One moment" : "Show details"}
                </Button>
              ) : (
                <p className="mt-3 text-sm text-brand-warning">{u.state === "replaced" ? "This account was replaced. Its replacement comes in its own email." : "This account can't be shown here. Write to us and we will help."}</p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-5 text-sm">
        <a href={guideHref} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-brand-gold underline underline-offset-4">
          Read the warm-up guide before you sign in
        </a>
      </p>
      <p className="mt-2 text-xs text-muted-foreground">Save your details somewhere safe. They hide after 5 minutes, and this page asks for a new code after 30.</p>
      {help}
    </Frame>
  );
}
