import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { sweepBlitzOrders } from "@/lib/payments/blitz";
import { sweepWholesaleLive } from "@/lib/wholesale/live";
import { alertLateOrders } from "@/lib/orders/late";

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
  const site = await sweepBlitzOrders();
  // Wholesale payment links: catch a missed payment, and move unpaid links
  // past their date to expired.
  const wholesale = await sweepWholesaleLive().catch((e) => {
    console.error("[blitz cron] wholesale check failed:", e instanceof Error ? e.message : e);
    return { failed: true as const };
  });
  // Paid orders past the usual target or past their promise: tell the owner once each.
  const delivery = await alertLateOrders().catch((e) => {
    console.error("[blitz cron] late order check failed:", e instanceof Error ? e.message : e);
    return { failed: true as const };
  });
  return NextResponse.json({ ...site, wholesale, delivery });
}
