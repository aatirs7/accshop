import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { accessView, openUnit, requestCode, verifyCode } from "@/lib/account-delivery/access";
import { deliveryEmailsOn } from "@/lib/account-delivery/config";
import { claimCookieOptions, NO_STORE, sameOrigin } from "@/lib/delivery/claim-cookies";
import { sendTracked } from "@/lib/email/resend";
import { env } from "@/lib/env";

export const runtime = "nodejs";

const cookieName = () => (env.APP_URL.startsWith("https") ? "__Host-acc_access" : "acc_access");

/** Everything the buyer's private page asks for. Always a POST, so neither the link nor an answer is kept in an address, a log or a cache. */
export async function POST(request: Request) {
  if (!(await deliveryEmailsOn(db))) return new NextResponse(null, { status: 404, headers: NO_STORE });
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403, headers: NO_STORE });
  const body = (await request.json().catch(() => null)) as { step?: unknown; token?: unknown; code?: unknown; unit?: unknown } | null;
  const jar = await cookies();
  const session = jar.get(cookieName())?.value;
  const answer = (value: unknown) => NextResponse.json(value, { headers: NO_STORE });
  switch (body?.step) {
    case "view":
      return answer(await accessView(db, body.token, session));
    case "send_code":
      return answer(await requestCode(db, (m) => sendTracked({ kind: "account_delivery", ...m }), body.token));
    case "check_code": {
      const r = await verifyCode(db, body.token, body.code);
      if (!r.ok) return answer(r);
      const res = answer(await accessView(db, body.token, r.session));
      res.cookies.set(cookieName(), r.session, claimCookieOptions(Math.floor((r.expiresAt.getTime() - Date.now()) / 1000)));
      return res;
    }
    case "open":
      return answer(await openUnit(db, body.token, session, body.unit));
    default:
      return new NextResponse(null, { status: 400, headers: NO_STORE });
  }
}
