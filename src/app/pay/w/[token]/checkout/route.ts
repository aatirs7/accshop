import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { checkWholesaleLive, liveDeps } from "@/lib/wholesale/live";
import { openWholesaleCheckout, payPath } from "@/lib/wholesale/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Pay button on the private wholesale page. POST only, so a link
 * preview or a crawler opening the page never opens a checkout. The buyer
 * is sent to Blitz only while the order is unpaid and inside its window,
 * and only to a checkout that is on file for this exact order.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const clean = token.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
  const page = `${env.APP_URL}${payPath(clean)}`;
  try {
    const r = await openWholesaleCheckout(db, clean, liveDeps());
    if (r.ok) return NextResponse.redirect(r.url, 303);
    if (r.reason === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (r.reason === "payment_found") {
      // Blitz already shows a payment on this order: settle or review it
      // now and show the buyer where it stands, without a second checkout.
      await checkWholesaleLive(r.bulkSaleId);
      return NextResponse.redirect(`${page}?back=1`, 303);
    }
    return NextResponse.redirect(r.reason === "unavailable" ? `${page}?busy=1` : page, 303);
  } catch (e) {
    console.error("[wholesale checkout]", e instanceof Error ? e.message : e);
    return NextResponse.redirect(`${page}?busy=1`, 303);
  }
}
