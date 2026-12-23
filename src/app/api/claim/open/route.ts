import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { claimCookie, NO_STORE, sameOrigin } from "@/lib/delivery/claim-cookies";
import { openClaim } from "@/lib/delivery/claims";
import { deliveryOn } from "@/lib/delivery/config";
import { liveDelivery } from "@/lib/delivery/live";

export const runtime = "nodejs";

/** "Show my details". The only answer on the site that carries them to a student: a POST, never stored by anything on the way. */
export async function POST(request: Request) {
  if (!(await deliveryOn(db, "claims"))) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const r = await openClaim(db, liveDelivery().reader, body?.token, (await cookies()).get(claimCookie())?.value);
  return NextResponse.json(r, { headers: NO_STORE });
}
