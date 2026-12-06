import { NextResponse } from "next/server";
import { blitzConfig, sweepBlitzOrders, verifyBlitzSignature } from "@/lib/payments/blitz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Blitz webhook. The signature is checked before any work. The payload is only
 * a trigger: a completed checkout makes us check every recent unpaid card order
 * against Blitz's status endpoint, which is the real proof. Idempotent, so
 * Blitz's retries are safe.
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
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    console.error("[blitz webhook] failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
