/**
 * A partner's referral link is /accounts?ref=<their id>. That page forwards
 * to a product, which drops the query, so the id is kept in a cookie until
 * checkout. It is only a hint: checkout looks the partner up again and
 * decides, and a code or an affiliate link still comes first
 * (src/lib/orders/credit.ts). A newer partner link replaces an older one.
 */
export const PARTNER_COOKIE = "acc_ref";

/** Partner ids as this shop makes them; anything else is ignored. */
export function cleanPartnerRef(raw: string | null | undefined): string | null {
  const ref = (raw ?? "").trim().toUpperCase();
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(ref) ? ref : null;
}
