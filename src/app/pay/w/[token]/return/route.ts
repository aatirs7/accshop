import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { checkWholesaleLive } from "@/lib/wholesale/live";
import { bulkSaleIdByToken, payPath } from "@/lib/wholesale/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Where Blitz sends the buyer back. Reaching this address proves nothing
 * and nothing in the query string is trusted: we look the order up by its
 * private link and ask Blitz about the checkouts we stored for it. The
 * buyer then lands on the order page, which shows where the payment stands.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const clean = token.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
  const id = await bulkSaleIdByToken(db, clean);
  if (!id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    await checkWholesaleLive(id);
  } catch (e) {
    // The webhook or the hourly sweep picks it up.
    console.error("[wholesale return]", e instanceof Error ? e.message : e);
  }
  return NextResponse.redirect(`${env.APP_URL}${payPath(clean)}?back=1`, 303);
}
