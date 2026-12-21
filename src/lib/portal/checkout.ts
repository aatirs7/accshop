import { and, asc, count, eq, notExists, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountSlots, partnerPricingRules, partners, products, stockAccounts } from "@/lib/db/schema";
import { createWholesaleOrder, MAX_QUANTITY, type Deps } from "@/lib/wholesale/store";
import { env } from "@/lib/env";
import { portalAudit } from "./audit";
import { portalCan } from "./permissions";
import type { PortalViewer } from "./sessions";

/**
 * Self-service wholesale purchase from the partner portal. The price comes
 * only from the organization's approved pricing rules on the server; the
 * browser never sends a price. The order itself is made by the same
 * canonical code that makes the owner's payment links, so payment checks,
 * paid totals, review cases and commission rules (none on wholesale) are
 * exactly the same. Nothing is reserved: stock is still assigned by the
 * owner after verification.
 */

/** A portal-made link stays payable this long. */
export const PORTAL_LINK_DAYS = 2;

export function portalCheckoutOn(): boolean {
  return env.PARTNER_PORTAL === "on" && env.PARTNER_PORTAL_CHECKOUT === "on";
}

export type PriceTier = { minQty: number; unitPriceCents: number };

export type CatalogItem = { productId: string; name: string; tiers: PriceTier[]; ready: number };

/** Pure: the approved unit price for a quantity, or null when no tier applies. */
export function priceFor(tiers: PriceTier[], quantity: number): number | null {
  let best: PriceTier | null = null;
  for (const t of tiers) if (t.minQty <= quantity && (!best || t.minQty > best.minQty)) best = t;
  return best?.unitPriceCents ?? null;
}

export type Quote = {
  productId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  /** Verified stock on hand right now, shared with the shop and not held for anyone. */
  readyNow: number;
  /** Units that will have to be sourced after payment. */
  toSource: number;
};

/** Pure: split a quantity into what is in stock now and what must be sourced. */
export function splitAvailability(quantity: number, readyNow: number): { fromStock: number; toSource: number } {
  const fromStock = Math.max(0, Math.min(quantity, readyNow));
  return { fromStock, toSource: quantity - fromStock };
}

/** Approved, unused stock not sitting in any order slot, per product. Counts only, never accounts. */
async function readyByProduct(db: Database): Promise<Map<string, number>> {
  const rows = await db
    .select({ productId: stockAccounts.productId, n: count() })
    .from(stockAccounts)
    .where(
      and(
        eq(stockAccounts.reviewStatus, "approved"),
        eq(stockAccounts.used, false),
        notExists(db.select({ x: sql`1` }).from(accountSlots).where(eq(accountSlots.stockAccountId, stockAccounts.id))),
      ),
    )
    .groupBy(stockAccounts.productId);
  return new Map(rows.map((r) => [r.productId, Number(r.n)]));
}

/** What this organization can buy, at its approved prices. Products without a rule are not offered. */
export async function portalCatalog(db: Database, viewer: PortalViewer): Promise<CatalogItem[]> {
  const [rules, ready] = await Promise.all([
    db
      .select({ productId: partnerPricingRules.productId, name: products.name, minQty: partnerPricingRules.minQty, unitPriceCents: partnerPricingRules.unitPriceCents })
      .from(partnerPricingRules)
      .innerJoin(products, eq(products.id, partnerPricingRules.productId))
      .innerJoin(partners, eq(partners.id, partnerPricingRules.partnerId))
      .where(and(eq(partnerPricingRules.partnerId, viewer.partnerId), eq(products.active, true), eq(partners.status, "approved")))
      .orderBy(asc(products.name), asc(partnerPricingRules.minQty)),
    readyByProduct(db),
  ]);
  const by = new Map<string, CatalogItem>();
  for (const r of rules) {
    const item = by.get(r.productId) ?? { productId: r.productId, name: r.name, tiers: [], ready: ready.get(r.productId) ?? 0 };
    item.tiers.push({ minQty: r.minQty, unitPriceCents: r.unitPriceCents });
    by.set(r.productId, item);
  }
  return [...by.values()];
}

export async function portalQuote(db: Database, viewer: PortalViewer, productId: string, quantity: unknown): Promise<{ ok: true; quote: Quote } | { ok: false; error: string }> {
  const q = typeof quantity === "number" ? quantity : Number(String(quantity ?? "").trim());
  if (!Number.isInteger(q) || q < 1) return { ok: false, error: "Enter how many units you want." };
  if (q > MAX_QUANTITY) return { ok: false, error: `For more than ${MAX_QUANTITY} units in one order, place two orders.` };
  const item = (await portalCatalog(db, viewer)).find((c) => c.productId === productId);
  if (!item) return { ok: false, error: "That product doesn't have an approved price for your organization. Ask ACCSHOPP." };
  const unit = priceFor(item.tiers, q);
  if (unit === null) {
    const min = Math.min(...item.tiers.map((t) => t.minQty));
    return { ok: false, error: `Your approved price starts at ${min} units.` };
  }
  const { toSource } = splitAvailability(q, item.ready);
  return { ok: true, quote: { productId, name: item.name, quantity: q, unitPriceCents: unit, totalCents: unit * q, readyNow: item.ready, toSource } };
}

export type PlaceResult = { ok: true; payPath: string; orderCode: string; already?: boolean } | { ok: false; error: string };

/**
 * Place the order after the member reviewed the quote. `expectedTotalCents`
 * is what they saw; if prices changed in between, the server refuses rather
 * than charging a different amount. `requestKey` makes a double click or a
 * retried request return the same order.
 */
export async function placePortalOrder(
  db: Database,
  viewer: PortalViewer,
  input: { productId: string; quantity: unknown; expectedTotalCents: unknown; requestKey: unknown; acknowledged: boolean },
  deps: Deps,
): Promise<PlaceResult> {
  if (!portalCheckoutOn()) return { ok: false, error: "Ordering from the portal isn't switched on yet." };
  if (!portalCan(viewer, "place_orders")) return { ok: false, error: "Not allowed." };
  const key = typeof input.requestKey === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(input.requestKey) ? input.requestKey : null;
  if (!key) return { ok: false, error: "Something went wrong. Reload the page and try again." };
  const q = await portalQuote(db, viewer, String(input.productId ?? ""), input.quantity);
  if (!q.ok) return q;
  if (q.quote.toSource > 0 && !input.acknowledged) {
    return { ok: false, error: "Please confirm you understand some units have to be sourced after payment." };
  }
  const expected = Number(input.expectedTotalCents);
  if (!Number.isInteger(expected) || expected !== q.quote.totalCents) {
    return { ok: false, error: "The price changed since you reviewed this order. Review it again before paying." };
  }

  // Scoped to the member so two members can never collide on a key.
  const requestKey = `portal:${viewer.memberId}:${key}`;
  const r = await createWholesaleOrder(
    db,
    {
      partnerId: viewer.partnerId,
      productId: q.quote.productId,
      quantity: q.quote.quantity,
      unitPriceCents: q.quote.unitPriceCents,
      expectedTotalCents: q.quote.totalCents,
      currency: "USD",
      buyerEmail: null,
      expiresInDays: PORTAL_LINK_DAYS,
      actorUserId: null,
      requestKey,
    },
    deps,
  );
  if (!r.ok) return r;
  if (!r.already) {
    await portalAudit(db, {
      partnerId: viewer.partnerId,
      actor: { kind: "member", memberId: viewer.memberId },
      action: "order.placed",
      entityType: "bulk_sale",
      entityId: r.bulkSaleId,
      metadata: { orderCode: r.orderCode, quantity: q.quote.quantity, totalCents: q.quote.totalCents, toSource: q.quote.toSource },
    });
  }
  return { ok: true, payPath: `/pay/w/${r.token}`, orderCode: r.orderCode, already: r.already };
}
