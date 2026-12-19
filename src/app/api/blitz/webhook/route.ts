import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { webhookEvents } from "@/lib/db/schema";
import { blitzConfig, sweepBlitzOrders, verifyBlitzSignature } from "@/lib/payments/blitz";
import { sweepWholesaleLive } from "@/lib/wholesale/live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Blitz webhook. The signature is checked before any work. The payload is only
 * a trigger: a completed checkout makes us check every recent unpaid card order
 * against Blitz's status endpoint, which is the real proof. Idempotent, so
 * Blitz's retries are safe.
 *
 * Wholesale payment link orders are checked the same way, after the site
 * orders. Blitz's delivery id is written down once the work is done, as a
 * record only: a repeat delivery is checked again and changes nothing.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const cfg = await blitzConfig();
  const check = verifyBlitzSignature(raw, req.headers.get("x-blitz-signature"), req.headers.get("x-blitz-timestamp"), cfg?.webhookSecret ?? null);
  if (!check.ok) {
    console.warn("[blitz webhook] rejected:", check.reason);
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  const event = req.headers.get("x-blitz-event") ?? "";
  if (event !== "checkout.completed") return NextResponse.json({ ok: true, ignored: event });
  try {
    const r = await sweepBlitzOrders(3, 40);
    // A wholesale hiccup must never change the answer Blitz gets for site
    // orders. The hourly sweep checks wholesale orders again.
    const wholesale = await sweepWholesaleLive().catch((e) => {
      console.error("[blitz webhook] wholesale check failed:", e instanceof Error ? e.message : e);
      return { failed: true as const };
    });
    const deliveryId = (req.headers.get("x-blitz-delivery-id") ?? "").trim().slice(0, 200);
    let repeat = false;
    if (deliveryId) {
      try {
        const made = await db
          .insert(webhookEvents)
          .values({ provider: "blitz", externalEventId: `blitz:${deliveryId}`, type: event })
          .onConflictDoNothing()
          .returning({ id: webhookEvents.id });
        repeat = made.length === 0;
      } catch (e) {
        console.error("[blitz webhook] delivery id not recorded:", e instanceof Error ? e.message : e);
      }
    }
    return NextResponse.json({ ok: true, ...r, wholesale, repeat });
  } catch (e) {
    console.error("[blitz webhook] failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
