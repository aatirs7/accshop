import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { runComparison } from "@/lib/delivery/compare";
import { deliveryOn } from "@/lib/delivery/config";
import { tidySends } from "@/lib/delivery/distributions";
import { liveDelivery } from "@/lib/delivery/live";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * The nightly comparison of stored tickets with Discord. NOT scheduled yet.
 * To schedule it, add this to "crons" in vercel.json:
 *   { "path": "/api/cron/tickets", "schedule": "37 8 * * *" }
 * The secret is checked before anything else; with the switch off it is 404.
 */
export async function GET(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await deliveryOn(db, "comparison"))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const deps = liveDelivery();
  const report = await runComparison(db, deps.reader, { trigger: "nightly", budgetMs: 40_000 });
  if (report.errors.length || report.counts.failed) console.error("[ticket comparison]", report.counts.failed, "not read", report.errors);
  const sends = (await deliveryOn(db, "claims")) ? await tidySends(db, deps) : null;
  return NextResponse.json({ ...report, sends });
}
