import { cookies } from "next/headers";
import { gte, sql } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { shopVisits } from "@/lib/db/schema";
import { SRC_COOKIE, readTouches } from "@/lib/sources/touch";
import { deviceOf, isBot, stepsOf } from "@/lib/visits";

export const runtime = "nodejs";

const body = z.object({ visit: z.uuid(), path: z.string().max(200) });
/** Far above real traffic. It only stops someone filling the table from outside. */
export const DAY_LIMIT = 20_000;
const nothing = () => new Response(null, { status: 204 });

/** Counts a step of a visit. It always answers the same, and never gets in the way of the shop. */
export async function POST(request: Request) {
  try {
    const ua = request.headers.get("user-agent");
    const site = request.headers.get("sec-fetch-site");
    // "Do not track me" as the browser sends it, robots, and calls from other sites.
    if (isBot(ua) || request.headers.get("sec-gpc") === "1" || (site !== null && site !== "same-origin")) return nothing();
    const parsed = body.safeParse(JSON.parse((await request.text()).slice(0, 500)));
    if (!parsed.success) return nothing();
    const steps = stepsOf(parsed.data.path);
    if (!steps.length) return nothing();
    // Anyone signed in as admin is the shop looking at itself.
    if ((await auth())?.user?.role === "admin") return nothing();
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(shopVisits).where(gte(shopVisits.createdAt, new Date(Date.now() - 86_400_000)));
    if (n >= DAY_LIMIT) return nothing();
    const last = readTouches((await cookies()).get(SRC_COOKIE)?.value)?.last;
    await db
      .insert(shopVisits)
      .values(steps.map((step) => ({ visit: parsed.data.visit, step, device: deviceOf(ua), source: last?.kind ?? "unknown", tag: last?.kind === "tag" ? last.tag : null })))
      .onConflictDoNothing();
  } catch (err) {
    console.error("Visit not counted:", err instanceof Error ? err.name : "unknown");
  }
  return nothing();
}
