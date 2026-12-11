import { NextResponse } from "next/server";
import { confirmBlitzOrder } from "@/lib/payments/blitz";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GAVE_UP = new Set(["CANCELLED", "CANCELED", "FAILED", "EXPIRED", "DECLINED"]);

/**
 * Where Blitz sends the buyer back. Nothing in the query string is trusted:
 * we look the order up by its code and ask Blitz for the stored order's status.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ orderCode: string }> }) {
  const { orderCode } = await params;
  const code = orderCode.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
  const done = `${env.APP_URL}/checkout/success?oc=${encodeURIComponent(code)}`;
  try {
    const r = await confirmBlitzOrder(code);
    if (r.kind === "unpaid" && GAVE_UP.has(r.status)) return NextResponse.redirect(`${done}&cancelled=1`, 303);
  } catch (e) {
    // The webhook or the hourly sweep picks it up; the buyer still sees their order.
    console.error("[blitz return]", code, e instanceof Error ? e.message : e);
  }
  return NextResponse.redirect(done, 303);
}
