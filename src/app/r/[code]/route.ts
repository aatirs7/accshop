import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { affiliates } from "@/lib/db/schema";
import { isReferralCode } from "@/lib/orders/credit-code";
import { AFF_COOKIE, affCookieOptions, cleanAffCode } from "@/lib/affiliate-ref";
import { SRC_COOKIE, affiliateLanding, srcCookieOptions } from "@/lib/sources/touch";

/** A page of this shop to go back to, or null. Never another site. */
function backTo(raw: string | null, base: string): URL | null {
  if (!raw || !/^\/(?![/\\])/.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    return url.origin === new URL(base).origin && !/^\/(?:r|api)(?:\/|$)/.test(url.pathname) ? url : null;
  } catch {
    return null;
  }
}

/**
 * accshopp.com/r/CODE: tag the visitor to that affiliate, then send them to the store.
 * With ?to= it is the second half of a ?code= link opened while another code
 * is saved (src/proxy.ts): the new code replaces it only when it is real.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/r/[code]">) {
  const { code: raw } = await ctx.params;
  const code = cleanAffCode(raw);
  const back = backTo(request.nextUrl.searchParams.get("to"), request.url);
  if (back) {
    const page = NextResponse.redirect(back);
    // ?code= links also carry partners' codes, so either kind counts here.
    if (code && (await isReferralCode(db, code))) page.cookies.set(AFF_COOKIE, code, affCookieOptions);
    return page;
  }
  const res = NextResponse.redirect(new URL("/accounts", request.url));
  // Reporting only: an affiliate link is a referral visit, never a direct one.
  const visit = (valid: boolean) => {
    const value = affiliateLanding(request.cookies.get(SRC_COOKIE)?.value, valid);
    if (value) res.cookies.set(SRC_COOKIE, value, srcCookieOptions);
    return res;
  };
  if (!code) return visit(false);
  const affiliate = await db.query.affiliates.findFirst({
    where: and(eq(affiliates.code, code), eq(affiliates.status, "active")),
    columns: { id: true },
  });
  if (affiliate) res.cookies.set(AFF_COOKIE, code, affCookieOptions);
  return visit(Boolean(affiliate));
}
