import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { runSupportPoll } from "@/lib/support/poll";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Every minute (Vercel Cron): the AI support bot reads new messages in the
 * Discord ticket channels it is allowed to watch. Does nothing while every
 * server is switched off.
 */
export async function GET(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const report = await runSupportPoll();
  if (report.errors.length) console.error("[support-bot]", report.errors);
  return NextResponse.json(report);
}
