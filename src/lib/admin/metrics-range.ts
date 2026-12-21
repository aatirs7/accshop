/**
 * The period the Overview and Finances read figures for. Every window is a
 * run of whole New York calendar days, worked out on the server, so "Today"
 * means since midnight in New York (EST or EDT, whichever applies that day)
 * wherever the owner opens the CRM. `to` is exclusive.
 *
 * The picker sends only the preset and, for a custom range, the two days.
 * Older links that carry `from` and `to` timestamps still open: a custom
 * range without day strings falls back to those timestamps.
 */

import { shopToday } from "@/lib/orders/status";

export const METRICS_PRESETS = ["today", "month", "7d", "30d", "all", "custom"] as const;
export type MetricsPreset = (typeof METRICS_PRESETS)[number];

export type MetricsRange = {
  preset: MetricsPreset;
  from?: Date;
  to?: Date;
  /** YYYY-MM-DD New York days, only present for custom ranges. */
  fromDay?: string;
  toDay?: string;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHOP_TZ = "America/New_York";

function parseTs(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? new Date(n) : undefined;
}

type Params = Record<string, string | string[] | undefined>;

function single(v: string | string[] | undefined) {
  return Array.isArray(v) ? v[0] : v;
}

function validDay(day: string | undefined): day is string {
  if (!day || !DAY_RE.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** The calendar day `delta` days after `day` (YYYY-MM-DD, no time zone involved). */
export function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/**
 * The instant a New York calendar day starts. Midnight is EST (05:00 UTC)
 * or EDT (04:00 UTC); on the days the clocks change, the change happens at
 * 2am, so midnight still has one clear offset.
 */
export function shopMidnight(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  for (const off of [5, 4]) {
    const t = new Date(Date.UTC(y, m - 1, d, off));
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(t);
    const get = (type: string) => parts.find((p) => p.type === type)?.value;
    const hour = Number(get("hour"));
    if (`${get("year")}-${get("month")}-${get("day")}` === day && (hour === 0 || hour === 24)) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, 5));
}

/** Whole New York days `firstDay` through `lastDay`, inclusive. */
export function shopDays(firstDay: string, lastDay: string): { from: Date; to: Date } {
  return { from: shopMidnight(firstDay), to: shopMidnight(addDays(lastDay, 1)) };
}

/**
 * Default (no params) is Today, from midnight New York time. Anything the
 * page can't read falls back to Today, so a stale bookmark never errors.
 */
export function parseMetricsRange(params: Params, now: Date = new Date()): MetricsRange {
  const preset = single(params.range);
  const today = shopToday(now);

  switch (preset) {
    case "month": {
      const first = `${today.slice(0, 7)}-01`;
      const [y, m] = today.split("-").map(Number);
      const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      return { preset, from: shopMidnight(first), to: shopMidnight(next) };
    }
    case "7d":
      return { preset, ...shopDays(addDays(today, -6), today) };
    case "30d":
      return { preset, ...shopDays(addDays(today, -29), today) };
    case "all":
      return { preset };
    case "custom": {
      const fromDay = single(params.fromDay);
      const toDay = single(params.toDay);
      const okFrom = validDay(fromDay) ? fromDay : undefined;
      const okTo = validDay(toDay) ? toDay : undefined;
      if (okFrom && okTo && okFrom <= okTo) return { preset, ...shopDays(okFrom, okTo), fromDay: okFrom, toDay: okTo };
      if (okFrom && !okTo) return { preset, from: shopMidnight(okFrom), fromDay: okFrom };
      if (okTo && !okFrom) return { preset, to: shopMidnight(addDays(okTo, 1)), toDay: okTo };
      // An older link with raw timestamps.
      const from = parseTs(single(params.from));
      const to = parseTs(single(params.to));
      if (from || to) return { preset, from, to };
      return { preset: "today", ...shopDays(today, today) };
    }
    case "today":
    default:
      return { preset: "today", ...shopDays(today, today) };
  }
}

/** "Dec 15 to Dec 21, New York time" for the last 7 days; null for the other periods. */
export function rangeSpan(range: MetricsRange): string | null {
  if (range.preset !== "7d" || !range.from || !range.to) return null;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: SHOP_TZ, month: "short", day: "numeric" });
  return `${day.format(range.from)} to ${day.format(new Date(range.to.getTime() - 1))}, New York time`;
}

export function rangeLabel(range: MetricsRange): string {
  switch (range.preset) {
    case "today":
      return "today";
    case "month":
      return "this month";
    case "7d":
      return "last 7 days";
    case "30d":
      return "last 30 days";
    case "all":
      return "all time";
    case "custom":
      return "custom range";
  }
}

/** The query string that reopens this period (for links between Overview and Finances). */
export function rangeQuery(range: MetricsRange): string {
  const q = new URLSearchParams({ range: range.preset });
  if (range.preset === "custom") {
    if (range.fromDay) q.set("fromDay", range.fromDay);
    if (range.toDay) q.set("toDay", range.toDay);
  }
  return q.toString();
}
