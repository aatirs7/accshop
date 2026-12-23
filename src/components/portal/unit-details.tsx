"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { portalOpenUnit } from "@/actions/portal";
import { MASK } from "@/lib/inventory/shared";
import { Button } from "@/components/ui/button";

/** Details hide themselves again after this long. */
const HIDE_AFTER_MS = 5 * 60 * 1000;

/**
 * One unit's sign-in details, opened by opening this page. The page itself
 * never contains a value: once it is really open in the member's browser it
 * asks the server action, which checks and records every open. A link to the
 * page, a page load ahead of time or the server's own render asks for nothing.
 * Values are kept in this component's memory only and go away on hide, after
 * HIDE_AFTER_MS or on leaving the page, and then come back only on a press.
 * With no `slotId` (the owner's preview) nothing can be opened.
 */
export function UnitDetails({ slotId, fields }: { slotId: string | null; fields: { field: string; label: string }[] }) {
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!values) return;
    const t = setTimeout(() => setValues(null), HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [values]);

  // Counts up on every ask and on leaving, so a late answer is dropped.
  const turn = useRef(0);
  const open = useCallback(() => {
    if (!slotId) return;
    const mine = ++turn.current;
    start(async () => {
      setError(null);
      const r = await portalOpenUnit(slotId).catch(() => ({ ok: false as const, error: "Couldn't reach the server. Check your connection and try again." }));
      if (mine !== turn.current) return;
      if (r.ok) setValues(Object.fromEntries(r.fields.map((f) => [f.field, f.value])));
      else setError(r.error);
    });
  }, [slotId]);

  // Opening the page is the access action: one ask, once the page is truly on screen.
  const asked = useRef(false);
  useEffect(() => {
    const first = () => {
      if (asked.current) return;
      asked.current = true;
      open();
    };
    if (!(document as Document & { prerendering?: boolean }).prerendering) return first();
    document.addEventListener("prerenderingchange", first, { once: true });
    return () => document.removeEventListener("prerenderingchange", first);
  }, [open]);

  // A browser can keep a left page whole for its Back button. Never with values on it.
  useEffect(() => {
    const leave = () => {
      turn.current++;
      flushSync(() => setValues(null));
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Couldn't copy. Select the text instead.");
    }
  };

  return (
    <div className="space-y-4">
      {fields.map((f) => (
        <div key={f.field}>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">{f.label}</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md border border-border/60 bg-background px-3 py-2 font-mono text-sm">
              {values ? values[f.field] ?? "Not on file" : MASK}
            </code>
            {values?.[f.field] != null && (
              <Button size="sm" variant="outline" onClick={() => copy(values[f.field])}>
                Copy
              </Button>
            )}
          </div>
        </div>
      ))}
      <Button className="h-11 w-full" variant={values ? "outline" : "default"} disabled={pending || !slotId} onClick={() => (values ? setValues(null) : open())}>
        {values ? "Hide details" : pending ? "Opening" : "Show details"}
      </Button>
      {error && <p className="text-center text-sm text-destructive">{error}</p>}
      <p className="text-center text-xs text-muted-foreground">
        {slotId
          ? "Each time a member opens a unit it is recorded with their name and the time, never the details themselves. They hide again after 5 minutes."
          : "Preview only. Details never open here."}
      </p>
    </div>
  );
}
