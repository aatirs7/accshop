import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { CLAIM_STATE_SECONDS, claimCookieOptions, claimStateCookie, NO_STORE, sameOrigin } from "@/lib/delivery/claim-cookies";
import { deliveryOn } from "@/lib/delivery/config";
import { discordIdentity } from "@/lib/delivery/identity";
import { isClaimToken, newToken } from "@/lib/delivery/notice";

export const runtime = "nodejs";

/** "Sign in with Discord" on the claim page. A press, never a plain link, so a link preview can't start one. */
export async function POST(request: Request) {
  if (!(await deliveryOn(db, "claims"))) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const token = (await request.formData().catch(() => null))?.get("token");
  if (!isClaimToken(token)) return NextResponse.redirect(new URL("/claim/again", env.APP_URL), { status: 303, headers: NO_STORE });
  const identity = await discordIdentity(db);
  if (!identity) return NextResponse.redirect(new URL(`/claim/${token}?signin=failed`, env.APP_URL), { status: 303, headers: NO_STORE });
  const state = newToken();
  const res = NextResponse.redirect(identity.authorizeUrl(state), { status: 303, headers: NO_STORE });
  res.cookies.set(claimStateCookie(), `${state}.${token}`, claimCookieOptions(CLAIM_STATE_SECONDS));
  return res;
}
