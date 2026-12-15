import { describe, expect, it } from "vitest";
import { shopDayStart } from "@/lib/orders/status";

describe("shopDayStart", () => {
  it("is New York midnight in winter (EST)", () => {
    expect(shopDayStart(new Date("2026-12-15T15:00:00Z")).toISOString()).toBe("2026-12-15T05:00:00.000Z");
  });
  it("is New York midnight in summer (EDT)", () => {
    expect(shopDayStart(new Date("2026-07-04T12:00:00Z")).toISOString()).toBe("2026-07-04T04:00:00.000Z");
  });
  it("uses the New York day, not the UTC day, late in the evening", () => {
    // 02:00 UTC on the 16th is still the 15th in New York.
    expect(shopDayStart(new Date("2026-12-16T02:00:00Z")).toISOString()).toBe("2026-12-15T05:00:00.000Z");
  });
});
