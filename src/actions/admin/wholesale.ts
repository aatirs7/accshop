"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/auth-helpers";
import { fulfilledDateToInstant } from "@/lib/orders/status";
import { checkWholesaleLive, liveDeps } from "@/lib/wholesale/live";
import {
  REVIEW_TEXT,
  acceptReviewedPayment,
  cancelWholesaleOrder,
  closeReview,
  createWholesaleOrder,
  payPath,
  recordPrepaidDelivery,
} from "@/lib/wholesale/store";
import type { ActionResult } from "./orders";

// Nothing here emails or messages a buyer. The admin copies the link and
// sends it themselves.

export type WholesaleActionResult = { ok: true; message?: string } | { ok: false; error: string };
export type CreateLinkResult =
  | { ok: true; url: string; orderCode: string; bulkSaleId: string }
  | { ok: false; error: string };

function refresh() {
  revalidatePath("/admin", "layout");
}

/** "290" or "290.50" to cents, exactly. Anything else is refused. */
function dollarsToCents(v: string): number | null {
  const t = v.replace(/[$,\s]/g, "");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

const createSchema = z.object({
  partnerId: z.string().trim().min(1).max(64),
  productId: z.string().trim().min(1).max(64),
  quantity: z.string().trim().regex(/^\d{1,4}$/),
  unitPrice: z.string().trim().min(1).max(20),
  total: z.string().trim().min(1).max(20),
  currency: z.string().trim(),
  buyerEmail: z.string().trim().max(254).optional(),
  expiresInDays: z.string().trim().regex(/^\d{1,2}$/),
  requestKey: z.string().trim().min(8).max(100),
});

/**
 * Create a pending bulk order and its payment link for an approved partner.
 * The server works the total out again from quantity and unit price and
 * refuses if it differs from what the admin saw.
 */
export async function createWholesaleLinkAction(formData: FormData): Promise<CreateLinkResult> {
  const admin = await requireAdmin();
  const parsed = createSchema.safeParse({
    partnerId: formData.get("partnerId"),
    productId: formData.get("productId"),
    quantity: formData.get("quantity"),
    unitPrice: formData.get("unitPrice"),
    total: formData.get("total"),
    currency: formData.get("currency"),
    buyerEmail: formData.get("buyerEmail") ?? undefined,
    expiresInDays: formData.get("expiresInDays"),
    requestKey: formData.get("requestKey"),
  });
  if (!parsed.success) return { ok: false, error: "Pick a partner and product, and enter the quantity and unit price." };
  const unitPriceCents = dollarsToCents(parsed.data.unitPrice);
  const expectedTotalCents = dollarsToCents(parsed.data.total);
  if (unitPriceCents == null || expectedTotalCents == null) {
    return { ok: false, error: "Enter the unit price in dollars, like 290 or 290.50." };
  }
  const r = await createWholesaleOrder(
    db,
    {
      partnerId: parsed.data.partnerId,
      productId: parsed.data.productId,
      quantity: Number(parsed.data.quantity),
      unitPriceCents,
      expectedTotalCents,
      currency: parsed.data.currency,
      buyerEmail: parsed.data.buyerEmail || null,
      expiresInDays: Number(parsed.data.expiresInDays),
      actorUserId: admin.id,
      requestKey: parsed.data.requestKey,
    },
    liveDeps(),
  );
  if (!r.ok) return r;
  refresh();
  return { ok: true, url: `${env.APP_URL}${payPath(r.token)}`, orderCode: r.orderCode, bulkSaleId: r.bulkSaleId };
}

const idSchema = z.string().trim().min(1).max(64);

/** Ask Blitz where the payment stands, now. */
export async function checkWholesalePaymentAction(bulkSaleId: string): Promise<WholesaleActionResult> {
  await requireAdmin();
  const id = idSchema.safeParse(bulkSaleId);
  if (!id.success) return { ok: false, error: "Unknown order." };
  try {
    const r = await checkWholesaleLive(id.data);
    refresh();
    switch (r.kind) {
      case "not_found":
        return { ok: false, error: "This bulk order has no payment link." };
      case "paid":
        return { ok: true, message: "Paid. Blitz confirmed the exact total." };
      case "already":
        return { ok: true, message: "Already paid. Nothing changed." };
      case "unpaid":
        return { ok: true, message: "Not paid yet." };
      case "review":
        return { ok: true, message: `Payment review. ${REVIEW_TEXT[r.reason]}` };
      case "closed":
        return { ok: true, message: r.status === "expired" ? "No payment. The link has expired." : "No payment. The link is cancelled." };
    }
  } catch (e) {
    console.error("[wholesale check]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Blitz could not be reached. Try again in a minute." };
  }
}

export async function cancelWholesaleLinkAction(bulkSaleId: string): Promise<WholesaleActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(bulkSaleId);
  if (!id.success) return { ok: false, error: "Unknown order." };
  const r = await cancelWholesaleOrder(db, id.data, admin.id, liveDeps());
  refresh();
  return r;
}

export async function acceptReviewedPaymentAction(bulkSaleId: string): Promise<WholesaleActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(bulkSaleId);
  if (!id.success) return { ok: false, error: "Unknown order." };
  try {
    const r = await acceptReviewedPayment(db, id.data, admin.id, liveDeps());
    refresh();
    return r;
  } catch (e) {
    console.error("[wholesale accept]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Blitz could not be reached, so nothing was accepted. Try again in a minute." };
  }
}

export async function closeWholesaleReviewAction(bulkSaleId: string, note: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(bulkSaleId);
  if (!id.success) return { ok: false, error: "Unknown order." };
  const r = await closeReview(db, id.data, admin.id, String(note ?? ""));
  refresh();
  return r.ok ? { ok: true } : r;
}

/**
 * The audited exception: record a unit that was genuinely handed over
 * before this order was paid, at the day it really happened.
 */
export async function recordPrepaidDeliveryAction(slotId: string, day: string, reason: string, confirmed: boolean): Promise<WholesaleActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(slotId);
  const at = fulfilledDateToInstant(String(day ?? ""));
  if (!id.success) return { ok: false, error: "Unknown account." };
  if (!at) return { ok: false, error: "Pick the day it was really delivered. It can't be in the future." };
  const r = await recordPrepaidDelivery(db, { slotId: id.data, at, reason: String(reason ?? ""), confirmed: confirmed === true, actorUserId: admin.id });
  refresh();
  return r;
}
