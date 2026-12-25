import { env } from "@/lib/env";
import { feedAccess } from "@/lib/feeds/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Read-only business summary for the owner's ASID workspace.
 * `Authorization: Bearer <ASID_FEED_SECRET>`, checked before the database is
 * even loaded. Not set: 503. Wrong: 401. Removing the variable closes it.
 */
export async function GET(req: Request): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const access = feedAccess(req.headers.get("authorization"), env.ASID_FEED_SECRET);
  if (access === "closed") return Response.json({ error: "Feed not configured" }, { status: 503, headers });
  if (access === "unauthorized") return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  const [{ db }, { SOURCES_HEADER, SOURCES_V1, asidFeed, asidFeedWithSources }, { PARTNERS_HEADER, PARTNERS_V1, WHOLESALE_HEADER, WHOLESALE_V1, asidPartners, asidStock, asidWholesale }] = await Promise.all([import("@/lib/db"), import("@/lib/feeds/asid"), import("@/lib/feeds/asid-partners")]);
  const now = new Date();
  // The receiver refuses fields it doesn't know, so each extra block is sent only when asked for.
  const wantsSources = req.headers.get(SOURCES_HEADER) === SOURCES_V1;
  const wantsPartners = req.headers.get(PARTNERS_HEADER) === PARTNERS_V1;
  const feed = await (wantsSources ? asidFeedWithSources(db, now) : asidFeed(db, now));
  const wantsWholesale = req.headers.get(WHOLESALE_HEADER) === WHOLESALE_V1;
  const [partners, stock, wholesale] = await Promise.all([wantsPartners ? asidPartners(db, now) : undefined, wantsPartners ? asidStock(db) : undefined, wantsWholesale ? asidWholesale(db, now) : undefined]);
  // A block nobody asked for is undefined, and JSON leaves it out.
  return Response.json({ ...feed, partners, stock, wholesale }, { headers });
}
