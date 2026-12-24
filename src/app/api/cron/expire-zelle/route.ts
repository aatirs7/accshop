import { NextResponse } from "next/server";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders, shopVisits } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/**
 * Daily Vercel cron: cancel hand-confirmed orders (Zelle, PayPal, Venmo,
 * Cash App) and card checkouts left unpaid for more than 48 hours, so the
 * admin's awaiting-payment queue stays honest. A card payment that lands later
 * is still recorded by the Blitz sweep.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!env.CRON_SECRET || authHeader !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const expired = await db
    .update(orders)
    .set({ paymentStatus: "cancelled" })
    .where(
      and(
        inArray(orders.paymentMethod, ["zelle", "paypal", "venmo", "cashapp", "blitz"]),
        eq(orders.paymentStatus, "pending"),
        lt(orders.createdAt, cutoff),
      ),
    )
    .returning({ id: orders.id, orderCode: orders.orderCode });

  for (const o of expired) {
    await audit({
      action: "order.expired_unpaid",
      entityType: "order",
      entityId: o.id,
      metadata: { orderCode: o.orderCode },
    });
  }

  // Visit counts are kept for 13 months, enough to compare a month with the same one last year.
  await db.delete(shopVisits).where(lt(shopVisits.createdAt, new Date(Date.now() - 396 * 86_400_000)));

  return NextResponse.json({ cancelled: expired.length });
}
