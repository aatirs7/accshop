"use server";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { deliverables, orders, users } from "@/lib/db/schema";
import { requireUser } from "@/lib/auth-helpers";
import { fileClaim } from "@/lib/orders/claim";
import { adminEmails, env } from "@/lib/env";
import { sendEmail } from "@/lib/email/resend";
import { AdminNotifyEmail } from "@/lib/email/templates";
import { sendPushToAdmins } from "@/lib/push/send";
import { audit } from "@/lib/audit";

const reason = z.string().trim().min(10).max(2000);
const claimSchema = z.object({ deliverableId: z.string().min(1), reason });
const orderClaimSchema = z.object({
  orderCode: z.string().trim().min(3).max(40),
  email: z.string().trim().email().max(200),
  reason,
  // Hidden from people. Only a bot fills it in.
  website: z.string().max(500).optional(),
});

export type ClaimResult = { ok: true } | { ok: false; error: string };
const TOO_SHORT = "Please describe the problem in at least 10 characters.";

/** The phone alert is the one that works without shop email. It names no buyer and repeats nothing they wrote. */
async function tellTeam(orderCode: string, email: string, words: string) {
  try {
    await sendPushToAdmins({ title: "New warranty claim", body: `Order ${orderCode}. Open it to review.`, url: "/admin/claims" });
  } catch (e) {
    console.error("[claim alert]", e instanceof Error ? e.name : "failed");
  }
  await Promise.all(
    adminEmails.map((to) =>
      sendEmail({
        kind: "team",
        to,
        subject: `Warranty claim, ${orderCode}`,
        react: AdminNotifyEmail({
          heading: "New warranty claim",
          lines: [`Order ${orderCode}`, `Customer: ${email}`, words],
          url: `${env.APP_URL}/admin/claims`,
        }),
        text: `New warranty claim on ${orderCode}: ${words}`,
      }),
    ),
  );
}

export async function submitWarrantyClaim(_prev: ClaimResult | null, formData: FormData): Promise<ClaimResult> {
  const user = await requireUser();
  const parsed = claimSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: TOO_SHORT };

  const deliverable = await db.query.deliverables.findFirst({
    where: eq(deliverables.id, parsed.data.deliverableId),
    with: { order: true },
  });
  if (!deliverable || deliverable.order.userId !== user.id) {
    return { ok: false, error: "Account not found on your orders." };
  }
  const claim = await fileClaim(db, deliverable, deliverable.order.createdAt, user.id, parsed.data.reason);
  if ("error" in claim) return { ok: false, error: claim.error };

  await audit({ actorUserId: user.id, action: "claim.submitted", entityType: "warranty_claim", entityId: claim.id, metadata: { orderCode: deliverable.order.orderCode } });
  await tellTeam(deliverable.order.orderCode, user.email ?? "", parsed.data.reason);
  return { ok: true };
}

/**
 * A claim without signing in: the order code and the email on the order must
 * both match. A wrong pair always gets the same answer, so this can't be used
 * to find out who bought. An order with several accounts goes to a person,
 * because the form can't know which account is meant.
 */
export async function submitOrderClaim(_prev: ClaimResult | null, formData: FormData): Promise<ClaimResult> {
  const parsed = orderClaimSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { ok: false, error: field === "reason" ? TOO_SHORT : "Check the order code and the email address." };
  }
  const d = parsed.data;
  if (d.website) return { ok: true };

  const [order] = await db
    .select({ id: orders.id, code: orders.orderCode, userId: orders.userId, createdAt: orders.createdAt, payment: orders.paymentStatus, email: users.email })
    .from(orders)
    .innerJoin(users, eq(users.id, orders.userId))
    .where(and(eq(orders.orderCode, d.orderCode.toUpperCase()), sql`lower(${users.email}) = ${d.email.toLowerCase()}`));
  if (!order || order.payment !== "paid") {
    return { ok: false, error: `We can't find a paid order with that code and email. Check both, or email ${env.SUPPORT_EMAIL}.` };
  }
  const units = await db.query.deliverables.findMany({ where: eq(deliverables.orderId, order.id) });
  // A replaced account keeps its row, so the account the buyer holds now is the one nothing replaced.
  const replaced = new Set(units.map((u) => u.replacesDeliverableId));
  const current = units.filter((u) => u.status === "delivered" && !replaced.has(u.id));
  if (current.length === 0 && units.some((u) => u.replacesDeliverableId)) {
    return { ok: false, error: `A replacement is already being prepared for this order. Questions? Email ${env.SUPPORT_EMAIL}.` };
  }
  if (current.length === 0) return { ok: false, error: "Warranty starts once the account is delivered." };
  if (current.length > 1) {
    return { ok: false, error: `This order has more than one account. Email ${env.SUPPORT_EMAIL} with the order code and the TikTok username that has the problem.` };
  }
  const claim = await fileClaim(db, current[0], order.createdAt, order.userId, d.reason);
  if ("error" in claim) return { ok: false, error: claim.error };

  await audit({ action: "claim.submitted", entityType: "warranty_claim", entityId: claim.id, metadata: { orderCode: order.code, signedIn: false } });
  await tellTeam(order.code, order.email ?? "", d.reason);
  return { ok: true };
}
