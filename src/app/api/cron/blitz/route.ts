import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { sweepBlitzOrders } from "@/lib/payments/blitz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Hourly at :13: catch any card payment whose return page or webhook was missed.
 * A safety net only (the return page and the Blitz webhook mark orders paid),
 * kept hourly so it does not keep the Neon database awake.
 */
export async function GET(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await sweepBlitzOrders());
}
