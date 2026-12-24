import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerPricingRules, partners, products } from "@/lib/db/schema";
import { blitzPublicSettings } from "@/lib/payments/blitz";

/** What the Create payment link form needs: approved partners, active products, pricing hints. Never a secret. */
export async function wholesaleFormData() {
  const [partnerRows, productRows, rules, blitz] = await Promise.all([
    db.select({ id: partners.id, name: partners.businessName }).from(partners).where(eq(partners.status, "approved")).orderBy(asc(partners.businessName)),
    db.select({ id: products.id, name: products.name }).from(products).where(eq(products.active, true)).orderBy(asc(products.sort)),
    db
      .select({ partnerId: partnerPricingRules.partnerId, productId: partnerPricingRules.productId, minQty: partnerPricingRules.minQty, unitPriceCents: partnerPricingRules.unitPriceCents })
      .from(partnerPricingRules),
    blitzPublicSettings(),
  ]);
  // A saved Blitz key is enough. The site's card checkout switch is separate and is not touched.
  return { partners: partnerRows, products: productRows, rules, blitzReady: Boolean(blitz.keyHint), cardPaused: Boolean(blitz.keyHint) && !blitz.enabled };
}
