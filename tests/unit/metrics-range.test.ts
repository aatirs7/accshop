import { describe, expect, it } from "vitest";
import { parseMetricsRange, rangeLabel, rangeQuery, rangeSpan } from "@/lib/admin/metrics-range";

// The Overview now opens on Today, from midnight New York time (owner
// approved, Dec 2026). It used to open on a rolling 30 days.
describe("admin overview metrics range", () => {
  const now = new Date("2026-09-09T16:00:00Z");

  it("defaults to Today in New York days when nothing is picked", () => {
    const r = parseMetricsRange({}, now);
    expect(r.preset).toBe("today");
    expect(r.from?.toISOString()).toBe("2026-09-09T04:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-09-10T04:00:00.000Z");
    expect(rangeLabel(r)).toBe("today");
  });

  it("works the window out on the server, ignoring browser timestamps for presets", () => {
    const r = parseMetricsRange({ range: "today", from: "1000", to: "2000" }, now);
    expect(r.from?.toISOString()).toBe("2026-09-09T04:00:00.000Z");
  });

  it("keeps the older presets for old links", () => {
    const r7 = parseMetricsRange({ range: "7d" }, now);
    expect(r7.from?.toISOString()).toBe("2026-09-03T04:00:00.000Z");
    expect(rangeLabel(parseMetricsRange({ range: "30d" }, now))).toBe("last 30 days");
  });

  it("last 7 days is today plus the six days before it, in New York days", () => {
    // 11:30pm in New York on Dec 21 is already Dec 22 in UTC.
    const late = parseMetricsRange({ range: "7d" }, new Date("2026-12-22T04:30:00Z"));
    expect(late.from?.toISOString()).toBe("2026-12-15T05:00:00.000Z");
    expect(late.to?.toISOString()).toBe("2026-12-22T05:00:00.000Z");
    expect(rangeLabel(late)).toBe("last 7 days");
    expect(rangeSpan(late)).toBe("Dec 15 to Dec 21, New York time");
    // Half an hour later the window moves on by one day.
    expect(rangeSpan(parseMetricsRange({ range: "7d" }, new Date("2026-12-22T05:00:00Z")))).toBe("Dec 16 to Dec 22, New York time");
    // Across the November clock change it is still seven calendar days (169 hours).
    const fall = parseMetricsRange({ range: "7d" }, new Date("2026-11-03T17:00:00Z"));
    expect(fall.from?.toISOString()).toBe("2026-10-28T04:00:00.000Z");
    expect(fall.to?.toISOString()).toBe("2026-11-04T05:00:00.000Z");
    expect(rangeSpan(parseMetricsRange({ range: "month" }, now))).toBeNull();
  });

  it("has no bounds for all time", () => {
    const r = parseMetricsRange({ range: "all" }, now);
    expect(r.from).toBeUndefined();
    expect(r.to).toBeUndefined();
  });

  it("keeps the picked days for a custom range", () => {
    const r = parseMetricsRange({ range: "custom", fromDay: "2026-09-01", toDay: "2026-09-08" }, now);
    expect(r.preset).toBe("custom");
    expect(r.fromDay).toBe("2026-09-01");
    expect(r.toDay).toBe("2026-09-08");
    expect(r.from?.toISOString()).toBe("2026-09-01T04:00:00.000Z");
    expect(r.to?.toISOString()).toBe("2026-09-09T04:00:00.000Z");
    expect(rangeQuery(r)).toBe("range=custom&fromDay=2026-09-01&toDay=2026-09-08");
  });

  it("falls back safely on bad input", () => {
    expect(parseMetricsRange({ range: "custom" }, now).preset).toBe("today");
    expect(parseMetricsRange({ range: "nope", from: "abc" }, now).preset).toBe("today");
    expect(parseMetricsRange({ range: "custom", from: "1", fromDay: "x" }, now).fromDay).toBeUndefined();
  });
});
