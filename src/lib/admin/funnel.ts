import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { auditLogs, bulkInquiries, orders, shopVisits, users } from "@/lib/db/schema";
import { DEMO_EMAILS, TEST_BUYER_EMAILS } from "@/lib/db/queries/demo-exclusion";
import { notArchived } from "@/lib/inquiries/archive";
import { deviceOf, type Device } from "@/lib/visits";

export const FUNNEL_STEPS = ["shop", "product", "checkout", "submitted", "payment_page", "paid", "delivered"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];
export const FUNNEL_LABEL: Record<FunnelStep, string> = {
  shop: "Visited the shop",
  product: "Opened a product",
  checkout: "Opened checkout",
  submitted: "Pressed Buy",
  payment_page: "Reached a way to pay",
  paid: "Paid",
  delivered: "Delivered",
};
type Count = Record<Device | "all", number>;
export type Funnel = {
  steps: { step: FunnelStep; count: Count }[];
  /** People, not attempts: one buyer pressing Buy five times is one. */
  buyers: number;
  sources: { source: string; tag: string | null; visits: number; checkouts: number }[];
  inquiries: number;
  /** When counting visits began, or null before the first one. Earlier visits are unknown, not zero. */
  countingSince: Date | null;
};
export type FunnelWindow = { from?: Date; to?: Date };

/**
 * Visits come from the browser, everything from "Pressed Buy" on from the
 * orders made in the same period. Orders by admins, demo buyers and the
 * owner's own test buyer are left out. Payment links and sales typed in by
 * hand never pass the shop, so they are not here.
 */
export async function funnel(db: Database, { from, to }: FunnelWindow): Promise<Funnel> {
  const inside = (col: typeof orders.createdAt | typeof shopVisits.createdAt | typeof bulkInquiries.createdAt) => and(from ? gte(col, from) : undefined, to ? lt(col, to) : undefined);
  const [visits, bySource, made, [leads], [since]] = await Promise.all([
    db.select({ step: shopVisits.step, device: shopVisits.device, n: sql<number>`count(*)::int` }).from(shopVisits).where(inside(shopVisits.createdAt)).groupBy(shopVisits.step, shopVisits.device),
    db
      .select({
        source: shopVisits.source,
        tag: shopVisits.tag,
        visits: sql<number>`(count(*) filter (where ${shopVisits.step} = 'shop'))::int`,
        checkouts: sql<number>`(count(*) filter (where ${shopVisits.step} = 'checkout'))::int`,
      })
      .from(shopVisits)
      .where(inside(shopVisits.createdAt))
      .groupBy(shopVisits.source, shopVisits.tag),
    db
      .select({ id: orders.id, userId: orders.userId, email: users.email, role: users.role, method: orders.paymentMethod, blitz: orders.blitzOrderId, status: orders.paymentStatus, paidAt: orders.paidAt, deliveredAt: orders.deliveredAt })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .where(inside(orders.createdAt)),
    db.select({ n: sql<number>`count(*)::int` }).from(bulkInquiries).where(and(inside(bulkInquiries.createdAt), notArchived)),
    db.select({ at: sql<string | null>`min(${shopVisits.createdAt})` }).from(shopVisits),
  ]);

  const own = new Set([...DEMO_EMAILS, ...TEST_BUYER_EMAILS]);
  const real = made.filter((o) => o.role !== "admin" && !own.has((o.email ?? "").toLowerCase()));
  const agents = real.length
    ? await db
        .select({ id: auditLogs.entityId, ua: auditLogs.userAgent })
        .from(auditLogs)
        .where(and(eq(auditLogs.action, "order.created"), inArray(auditLogs.entityId, real.map((o) => o.id))))
    : [];
  const ua = new Map(agents.map((a) => [a.id, a.ua]));

  const count = Object.fromEntries(FUNNEL_STEPS.map((s) => [s, { all: 0, phone: 0, computer: 0, unknown: 0 }])) as Record<FunnelStep, Count>;
  const add = (step: FunnelStep, device: Device, n = 1) => {
    count[step][device] += n;
    count[step].all += n;
  };
  for (const v of visits) add(v.step as FunnelStep, v.device as Device, v.n);
  for (const o of real) {
    const device = deviceOf(ua.get(o.id) ?? null);
    add("submitted", device);
    // A card order without a card page never got that far. App payments show how to pay at once.
    if (o.paidAt || o.blitz || (o.method !== "blitz" && o.method !== "stripe")) add("payment_page", device);
    if (o.paidAt && o.status !== "pending" && o.status !== "cancelled") add("paid", device);
    if (o.paidAt && o.deliveredAt) add("delivered", device);
  }
  return {
    steps: FUNNEL_STEPS.map((step) => ({ step, count: count[step] })),
    buyers: new Set(real.map((o) => o.userId)).size,
    sources: bySource.sort((a, b) => b.visits - a.visits),
    inquiries: leads.n,
    countingSince: since?.at ? new Date(since.at) : null,
  };
}
