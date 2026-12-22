import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { Resend } from "resend";
import { env } from "@/lib/env";
import { portalSenderConfigured } from "@/lib/portal/config";
import { portalCodeEmail } from "@/lib/portal/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * TEMPORARY: the one internal sender test the owner approved on 2026-12-22, after DMARC was added.
 * Remove straight after use. The recipient and code are fixed, the code is
 * never stored so it opens nothing, and the fixed idempotency key makes Resend
 * send at most one email however often this is called.
 */
export async function POST(request: Request) {
  const secret = process.env.PORTAL_SENDER_TEST_SECRET;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== want.length || !timingSafeEqual(given, want)) return new NextResponse(null, { status: 404 });
  if (!portalSenderConfigured()) return NextResponse.json({ error: "sender not configured" }, { status: 409 });
  const message = portalCodeEmail("support@accshopp.com", "000000");
  const { data, error } = await new Resend(env.PORTAL_RESEND_API_KEY).emails.send(message, { idempotencyKey: "portal-sender-test-2026-12-22-dmarc" });
  return NextResponse.json({ id: data?.id ?? null, error: error?.name ?? null, from: message.from, replyTo: message.replyTo ?? null }, { status: error ? 502 : 200 });
}
