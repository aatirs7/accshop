import { describe, expect, it } from "vitest";
import { parseMetricsRange, rangeLabel, rangeQuery } from "@/lib/admin/metrics-range";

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
