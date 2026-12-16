import { db } from "@/lib/db";
import { promoCodeSettings } from "@/lib/db/schema";
import { PROMO_CODES } from "@/lib/promo-codes";

export type PromoCodeRow = {
  code: string;
  cents: number;
  active: boolean;
  /** True for codes the owner created in admin, false for built-in ones. */
  custom: boolean;
};

/**
 * Every promo code: the built-in ones in `PROMO_CODES` (on unless switched
 * off) plus the ones created in admin (rows with an amount). A built-in code
 * always keeps its built-in amount.
 */
export async function allPromoCodes(): Promise<PromoCodeRow[]> {
  const rows = await db.select().from(promoCodeSettings);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const list: PromoCodeRow[] = Object.entries(PROMO_CODES).map(([code, cents]) => ({
    code,
    cents,
    active: byCode.get(code)?.active ?? true,
    custom: false,
  }));
  for (const r of rows) {
    if (r.code in PROMO_CODES || r.amountCents == null || r.amountCents <= 0) continue;
    list.push({ code: r.code, cents: r.amountCents, active: r.active, custom: true });
  }
  return list;
}

/** The promo codes that work at checkout right now, with their amounts. */
export async function activePromoCodes(): Promise<Record<string, number>> {
  const list = await allPromoCodes();
  return Object.fromEntries(list.filter((p) => p.active).map((p) => [p.code, p.cents]));
}
