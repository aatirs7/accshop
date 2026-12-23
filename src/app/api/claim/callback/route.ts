import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { claimCookie, claimCookieOptions, claimStateCookie, NO_STORE, tokenFromState } from "@/lib/delivery/claim-cookies";
import { startClaimSession } from "@/lib/delivery/claims";
import { CLAIM_SESSION_MS, deliveryOn } from "@/lib/delivery/config";
import { discordIdentity } from "@/lib/delivery/identity";

export const runtime = "nodejs";

/**
 * Discord sends the student back here. It sits under /api because the rest of
 * the site reads a ?code= in an address as an affiliate code. Nothing is
 * claimed here: it only learns who is asking and returns to the claim page.
 */
export async function GET(request: Request) {
  if (!(await deliveryOn(db, "claims"))) return new NextResponse(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const token = tokenFromState((await cookies()).get(claimStateCookie())?.value, params.get("state"));
  const back = (path: string) => {
    const res = NextResponse.redirect(new URL(path, env.APP_URL), { status: 303, headers: NO_STORE });
    // One use, whatever the outcome.
    res.cookies.set(claimStateCookie(), "", claimCookieOptions(0));
    return res;
  };
  if (!token) return back("/claim/again");
  const code = params.get("code");
  if (!code) return back(`/claim/${token}?signin=cancelled`);
  const who = await (await discordIdentity(db))?.identify(code.slice(0, 200));
  const session = who ? await startClaimSession(db, token, who) : null;
  if (!session) return back(`/claim/${token}?signin=failed`);
  const res = back(`/claim/${token}`);
  res.cookies.set(claimCookie(), session.sessionToken, claimCookieOptions(CLAIM_SESSION_MS / 1000));
  return res;
}
