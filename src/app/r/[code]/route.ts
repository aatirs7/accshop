import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { affiliates } from "@/lib/db/schema";
import { AFF_COOKIE, affCookieOptions, cleanAffCode } from "@/lib/affiliate-ref";
import { SRC_COOKIE, affiliateLanding, srcCookieOptions } from "@/lib/sources/touch";

/** accshopp.com/r/CODE: tag the visitor to that affiliate, then send them to the store. */
export async function GET(request: NextRequest, ctx: RouteContext<"/r/[code]">) {
  const { code: raw } = await ctx.params;
  const code = cleanAffCode(raw);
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
