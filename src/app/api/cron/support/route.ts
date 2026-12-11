import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { supportPollNeeded } from "@/lib/support/gate";
import { runSupportPoll } from "@/lib/support/poll";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Every minute (Vercel Cron): the AI support bot reads new messages in the
 * Discord ticket channels it is allowed to watch. Does nothing while every
 * server is switched off.
 *
 * Discord is asked first: the database (Neon, which suspends when idle) is
 * only touched when a ticket channel saw activity in the last few minutes,
 * or on the hourly full sweep. See src/lib/support/gate.ts.
 */
export async function GET(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const gate = await supportPollNeeded();
  if (!gate.run) return NextResponse.json({ skipped: gate.reason });
  const report = await runSupportPoll();
  if (report.errors.length) console.error("[support-bot]", report.errors);
  return NextResponse.json({ ...report, reason: gate.reason });
}
