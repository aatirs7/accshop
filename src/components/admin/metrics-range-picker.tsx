"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { MetricsPreset } from "@/lib/admin/metrics-range";

const PRESETS: { key: MetricsPreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 days" },
  { key: "month", label: "This month" },
  { key: "all", label: "All time" },
  { key: "custom", label: "Custom" },
];

/** Today in New York, for the custom range's default end day. */
function todayInputValue(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

export function MetricsRangePicker({
  preset,
  fromDay,
  toDay,
  basePath = "/admin",
}: {
  preset: MetricsPreset;
  fromDay?: string;
  toDay?: string;
  /** The page the picker reloads (Overview or Finances). */
  basePath?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [customOpen, setCustomOpen] = useState(preset === "custom");
  const [from, setFrom] = useState(fromDay ?? "");
  const [to, setTo] = useState(toDay ?? todayInputValue());
  const [error, setError] = useState<string | null>(null);

  function go(params: Record<string, string>) {
    const qs = new URLSearchParams(params).toString();
    startTransition(() => router.push(qs ? `${basePath}?${qs}` : basePath));
  }

  function choose(key: MetricsPreset) {
    setError(null);
    if (key === "custom") {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    // The server works out the window in New York days, so Today is since
    // midnight New York time wherever the CRM is opened.
    go({ range: key });
  }

  function applyCustom() {
    if (!from || !to) {
      setError("Pick both a start and an end date.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      setError("Those dates don't look right.");
      return;
    }
    if (from > to) {
      setError("The start date must be on or before the end date.");
      return;
    }
    setError(null);
    go({ range: "custom", fromDay: from, toDay: to });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Metrics period">
        {PRESETS.map((p) => {
          const active =
            p.key === "custom" ? customOpen || preset === "custom" : preset === p.key && !customOpen;
          return (
            <Button
              key={p.key}
              type="button"
              size="sm"
              variant={active ? "default" : "outline"}
              className="rounded-full px-4"
              aria-pressed={active}
              disabled={pending}
              onClick={() => choose(p.key)}
            >
              {p.label}
            </Button>
          );
        })}
      </div>

      {customOpen && (
        <div className="mx-auto flex w-fit flex-wrap items-end justify-center gap-3 rounded-lg border border-border bg-card p-3">
          <div>
            <Label htmlFor="metrics-from" className="text-xs text-muted-foreground">
              From
            </Label>
            <Input
              id="metrics-from"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 w-auto"
            />
          </div>
          <div>
            <Label htmlFor="metrics-to" className="text-xs text-muted-foreground">
              To
            </Label>
            <Input
              id="metrics-to"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 w-auto"
            />
          </div>
          <Button type="button" size="sm" disabled={pending} onClick={applyCustom}>
            {pending ? "Loading…" : "Apply"}
          </Button>
          {error && <p className="basis-full text-xs text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}
