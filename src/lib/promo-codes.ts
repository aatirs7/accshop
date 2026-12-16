/**
 * Static, hand-issued promo codes (separate from the per-user email-capture
 * discounts in `emailCaptures`). Amount is capped in `startCheckout` so a
 * total never goes below $1. Shared between the server-side checkout action
 * and the client-side price preview so they never drift.
 */
export const PROMO_CODES: Record<string, number> = {
  THIRTY: 3000,
  GIFT: 15000,
  HUNDRED: 10000,
  TINY: 40000,
  FIFTY: 5000,
  "125": 12500,
  "250": 25000,
};

/** Promo codes made in admin: 2 to 20 letters, numbers or dashes, uppercase. */
export const PROMO_CODE_RE = /^[A-Z0-9](?:[A-Z0-9-]{0,18}[A-Z0-9])?$/;
/** Smallest and largest amount a code made in admin can take off, in cents. */
export const PROMO_MIN_CENTS = 100;
export const PROMO_MAX_CENTS = 100_000;

/** Same normalising checkout uses, plus dropping inner spaces. */
export function normalizePromoCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

/** Format check for a new code. Returns an error message, or null when valid. */
export function promoCodeFormatError(code: string): string | null {
  if (code.length < 2 || code.length > 20 || !PROMO_CODE_RE.test(code)) {
    return "Codes are 2 to 20 characters: letters, numbers or dashes.";
  }
  return null;
}

/**
 * Parse a dollar amount typed in admin ("30", "$12.50") into integer cents.
 * Returns null when it is not a valid amount in range.
 */
export function parsePromoAmountCents(raw: string): number | null {
  const s = raw.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < PROMO_MIN_CENTS || cents > PROMO_MAX_CENTS) return null;
  return cents;
}
