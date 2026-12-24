import { and, eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { affiliates, partners } from "@/lib/db/schema";
import { partnerCanRefer } from "@/lib/partners/referral";
import type { ResolvedPrice } from "@/lib/pricing";

export type OrderCredit = {
  source: "retail" | "partner" | "referral";
  partnerId: string | null;
  affiliateId: string | null;
  attributedCode: string | null;
};

/**
 * Who is credited for a site order, decided once at checkout.
 *
 * An order bought at wholesale partner prices credits nobody, whatever code
 * or link came with it: the discount is the whole deal, so no affiliate or
 * referral commission can ever be written for it. It stays the partner's own
 * purchase. Payment links and portal orders are wholesale records of their
 * own and never reach this or the commission code at all.
 *
 * At retail prices nothing changed: a code matches an active affiliate
 * first, then a partner's code, and ?ref= still works for partners. Nobody
 * earns from their own code.
 *
 * `code` is what the buyer typed and `linkCode` the one saved from a link.
 * The typed one wins when it can be credited. When it can't (a typo, a promo
 * code in the wrong box, a switched off code), the link keeps its credit.
 * Typing your own code is not a mistake: it earns nothing and never passes
 * the sale to someone else's link.
 */
export async function resolveCredit(
  db: Database,
  input: { price: ResolvedPrice; buyerUserId: string; code: string; linkCode?: string | null; refPartnerId?: string | null },
): Promise<OrderCredit> {
  const { price, buyerUserId, refPartnerId } = input;
  const credit: OrderCredit = { source: price.source, partnerId: price.partnerId, affiliateId: null, attributedCode: null };
  if (price.wholesale) return credit;

  for (const code of new Set([input.code, input.linkCode])) {
    if (!code) continue;
    const affiliate = await db.query.affiliates.findFirst({ where: eq(affiliates.code, code) });
    // Suspended or deactivated affiliates' codes no longer attribute sales.
    if (affiliate && affiliate.status === "active" && affiliate.userId !== buyerUserId) {
      return { ...credit, source: "referral", affiliateId: affiliate.id, attributedCode: affiliate.code };
    }
    const coach = await db.query.partners.findFirst({
      where: and(eq(partners.referralCode, code), eq(partners.status, "approved")),
    });
    // A name-only partner (no user) has no referral access.
    if (coach && partnerCanRefer(coach.userId, buyerUserId) && price.source === "retail") {
      return { source: "referral", partnerId: coach.id, affiliateId: null, attributedCode: coach.referralCode };
    }
    if ((affiliate?.status === "active" && affiliate.userId === buyerUserId) || (coach && coach.userId === buyerUserId)) break;
  }
  if (refPartnerId && price.source === "retail") {
    const refPartner = await db.query.partners.findFirst({
      where: and(eq(partners.id, refPartnerId), eq(partners.status, "approved")),
    });
    if (refPartner && partnerCanRefer(refPartner.userId, buyerUserId)) {
      return { source: "referral", partnerId: refPartner.id, affiliateId: null, attributedCode: null };
    }
  }
  return credit;
}
