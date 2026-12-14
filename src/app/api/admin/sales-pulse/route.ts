import { NextResponse } from "next/server";
import { and, eq, notInArray, sql, count } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { auth } from "@/lib/auth";
import { demoUserIds, testBuyerUserIds } from "@/lib/db/queries/demo-exclusion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A tiny heartbeat the admin dashboard polls to know when a new sale landed,
 * so it can play the money chime and celebrate while the app is open. Returns
 * the running count of paid orders, the latest paid time and that order's
 * total; the client chimes when the count goes up. Demo orders and the
 * owner's own test purchases are left out, same as the revenue numbers, so a
 * test buy never sets off a celebration. Admin only, read only.
 */
export async function GET() {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const [demoIds, testIds] = await Promise.all([demoUserIds(), testBuyerUserIds()]);
  const excluded = [...demoIds, ...testIds];
  const paid = eq(orders.paymentStatus, "paid");
  const where = excluded.length ? and(paid, notInArray(orders.userId, excluded)) : paid;

  const [[row], [latest]] = await Promise.all([
    db
      .select({
        paidCount: count(),
        latestPaidAt: sql<string | null>`max(${orders.paidAt})`,
      })
      .from(orders)
      .where(where),
    db
      .select({ totalCents: orders.totalCents })
      .from(orders)
      .where(where)
      .orderBy(sql`${orders.paidAt} desc nulls last`)
      .limit(1),
  ]);

  return NextResponse.json(
    {
      paidCount: Number(row?.paidCount ?? 0),
      latestPaidAt: row?.latestPaidAt ?? null,
      latestTotalCents: latest ? Number(latest.totalCents) : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
