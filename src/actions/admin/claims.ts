"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { warrantyClaims } from "@/lib/db/schema";
import { SlotRefusal, replaceForClaim } from "@/lib/inventory/slots";
import { requireAdmin } from "@/lib/auth-helpers";
import { env } from "@/lib/env";
import { sendEmail } from "@/lib/email/resend";
import { WarrantyClaimUpdateEmail } from "@/lib/email/templates";
import { audit } from "@/lib/audit";
import type { ActionResult } from "./orders";

const STATUS_LABELS: Record<string, string> = {
  in_review: "In review",
  replaced: "Approved, replacement on the way",
  refunded: "Approved, refunded",
  denied: "Denied",
};

/**
 * Resolve a warranty claim. "replaced" creates a fresh deliverable linked to
 * the failed one (or links an existing replacement); the admin then assigns
 * approved stock to it on the order, which charges its actual cost once.
 */
export async function resolveClaim(
  claimId: string,
  resolution: "in_review" | "replaced" | "refunded" | "denied",
  notes: string,
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const claim = await db.query.warrantyClaims.findFirst({
    where: eq(warrantyClaims.id, claimId),
    with: { order: true, user: true },
  });
  if (!claim) return { ok: false, error: "Claim not found." };
  if (claim.status === "replaced" || claim.status === "refunded" || claim.status === "denied") {
    return { ok: false, error: "Claim is already resolved." };
  }

  let replacementDeliverableId: string | null = null;
  if (resolution === "replaced") {
    // Same rules as Replace on an order or the Overview: one replacement per
    // account, and if the account was already replaced elsewhere the claim
    // is linked to that replacement instead of making a second one. The
    // actual cost is charged once, when stock is assigned to it.
    try {
      const r = await db.transaction((tx) =>
        replaceForClaim(tx, { deliverableId: claim.deliverableId, orderId: claim.orderId }),
      );
      replacementDeliverableId = r.replacementDeliverableId;
    } catch (err) {
      if (err instanceof SlotRefusal) return { ok: false, error: err.message };
      throw err;
    }
  }

  await db
    .update(warrantyClaims)
    .set({
      status: resolution,
      resolutionNotes: notes || null,
      replacementDeliverableId,
      resolvedAt: resolution === "in_review" ? null : new Date(),
    })
    .where(eq(warrantyClaims.id, claimId));

  await audit({
    actorUserId: admin.id,
    action: `claim.${resolution}`,
    entityType: "warranty_claim",
    entityId: claimId,
    metadata: { orderCode: claim.order.orderCode, replacementDeliverableId },
  });

  await sendEmail({
    kind: "claim",
    to: claim.user.email,
    subject: `Warranty claim update, ${claim.order.orderCode}`,
    react: WarrantyClaimUpdateEmail({
      orderCode: claim.order.orderCode,
      statusLabel: STATUS_LABELS[resolution] ?? resolution,
      notes: notes || undefined,
      dashboardUrl: `${env.APP_URL}/dashboard/orders/${claim.order.orderCode}`,
    }),
    text: `Your warranty claim on ${claim.order.orderCode} is now: ${STATUS_LABELS[resolution] ?? resolution}. ${notes}`,
  });

  revalidatePath("/admin/claims");
  return { ok: true };
}
