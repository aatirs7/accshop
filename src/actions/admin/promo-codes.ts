"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { promoCodeSettings } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import {
  PROMO_CODES,
  normalizePromoCode,
  parsePromoAmountCents,
  promoCodeFormatError,
} from "@/lib/promo-codes";
import { audit } from "@/lib/audit";
import type { ActionResult } from "@/actions/admin/orders";

/** Switch a promo code (built-in or created in admin) on or off at checkout. */
export async function setPromoCodeActive(code: string, active: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!(code in PROMO_CODES)) {
    const row = await db.query.promoCodeSettings.findFirst({
      where: eq(promoCodeSettings.code, code),
      columns: { amountCents: true },
    });
    if (!row || row.amountCents == null) return { ok: false, error: "Unknown promo code." };
  }
  await db
    .insert(promoCodeSettings)
    .values({ code, active, updatedAt: new Date() })
    .onConflictDoUpdate({ target: promoCodeSettings.code, set: { active, updatedAt: new Date() } });
  await audit({
    actorUserId: admin.id,
    action: active ? "promo.enabled" : "promo.disabled",
    entityType: "promo_code",
    entityId: code,
  });
  revalidatePath("/admin/promo-codes");
  return { ok: true };
}

/** Create a new fixed-amount promo code. It works at checkout right away. */
export async function createPromoCode(input: { code: string; amount: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const code = normalizePromoCode(String(input.code ?? ""));
  const formatError = promoCodeFormatError(code);
  if (formatError) return { ok: false, error: formatError };
  const amountCents = parsePromoAmountCents(String(input.amount ?? ""));
  if (amountCents == null) {
    return { ok: false, error: "Enter how much it takes off, between $1 and $1,000." };
  }
  if (code in PROMO_CODES) return { ok: false, error: `${code} already exists.` };

  const [created] = await db
    .insert(promoCodeSettings)
    .values({ code, active: true, amountCents, updatedAt: new Date() })
    .onConflictDoNothing({ target: promoCodeSettings.code })
    .returning({ code: promoCodeSettings.code });
  if (!created) return { ok: false, error: `${code} already exists.` };

  await audit({
    actorUserId: admin.id,
    action: "promo.created",
    entityType: "promo_code",
    entityId: code,
    metadata: { amountCents },
  });
  revalidatePath("/admin/promo-codes");
  return { ok: true };
}
