import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { sweepBlitzOrders } from "@/lib/payments/blitz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every 5 minutes: catch any card payment whose return page or webhook was missed. */
export async function GET(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await sweepBlitzOrders());
}
