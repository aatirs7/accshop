import { describe, expect, it } from "vitest";
import {
  normalizePromoCode,
  parsePromoAmountCents,
  promoCodeFormatError,
} from "@/lib/promo-codes";

describe("promo codes made in admin", () => {
  it("normalises to uppercase without spaces", () => {
    expect(normalizePromoCode("  spring sale ")).toBe("SPRINGSALE");
  });

  it("accepts letters, numbers and inner dashes", () => {
    for (const c of ["SPRING", "75", "VIP-2027", "A1"]) expect(promoCodeFormatError(c)).toBeNull();
    for (const c of ["", "A", "-SPRING", "SPRING-", "SPR!NG", "X".repeat(21)]) {
      expect(promoCodeFormatError(c)).not.toBeNull();
    }
  });

  it("parses dollar amounts to integer cents within range", () => {
    expect(parsePromoAmountCents("30")).toBe(3000);
    expect(parsePromoAmountCents("$12.5")).toBe(1250);
    expect(parsePromoAmountCents("1,000")).toBe(100000);
    expect(parsePromoAmountCents("0.99")).toBeNull();
    expect(parsePromoAmountCents("1000.01")).toBeNull();
    expect(parsePromoAmountCents("-5")).toBeNull();
    expect(parsePromoAmountCents("abc")).toBeNull();
    expect(parsePromoAmountCents("1.234")).toBeNull();
  });
});
