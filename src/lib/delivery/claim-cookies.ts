import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { isClaimToken } from "./notice";

/**
 * Two cookies of the claim page. One remembers which link a Discord sign-in
 * was started from, for ten minutes and one use. The other is the short
 * sign-in itself. Both are http-only and bound to this host, and neither opens
 * anything else on the site.
 */
const secure = () => env.APP_URL.startsWith("https");
const named = (n: string) => (secure() ? `__Host-${n}` : n);
export const claimCookie = () => named("acc_claim");
export const claimStateCookie = () => named("acc_claim_state");
export const CLAIM_STATE_SECONDS = 10 * 60;

export const claimCookieOptions = (maxAge: number) => ({ httpOnly: true, secure: secure(), sameSite: "lax" as const, path: "/", maxAge });

/** The link the sign-in was started from, if the state Discord hands back is the one we gave. */
export function tokenFromState(cookie: string | undefined, state: string | null): string | null {
  const [expected, token] = (cookie ?? "").split(".");
  if (!isClaimToken(expected) || !isClaimToken(token) || !isClaimToken(state)) return null;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(state)) ? token : null;
}

/** A form or request from our own page, not from another site. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  try {
    return Boolean(origin) && new URL(origin!).host === request.headers.get("host");
  } catch {
    return false;
  }
}

export const NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
