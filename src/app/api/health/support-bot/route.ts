import { NextResponse } from "next/server";
import { botConfigured, botGuilds, botUser } from "@/lib/support/discord";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * Uptime check for the support bot, pinged by the monitoring every 10 minutes.
 * Asks Discord whether the bot's account works and is in a server. It never
 * touches the database (Neon suspends when idle) and returns only up or down:
 * no names, ids or error text. The answer is kept for a minute so a stranger
 * reloading this address cannot use up the bot's Discord rate limit.
 */
const KEEP_MS = 60_000;
let last: { ok: boolean; at: number } | null = null;

export async function GET() {
  if (!last || Date.now() - last.at > KEEP_MS) {
    let ok = false;
    try {
      ok = botConfigured() && !!(await botUser()).id && (await botGuilds()).length > 0;
    } catch {
      ok = false;
    }
    last = { ok, at: Date.now() };
  }
  return NextResponse.json({ ok: last.ok }, { status: last.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
