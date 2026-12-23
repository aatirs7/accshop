"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { bulkSales, orders } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import {
  applyOrderEdit,
  commissionPaidOut,
  deleteOrderRows,
} from "@/lib/orders/admin-edits";
import { shopDateString, shopToday } from "@/lib/orders/status";
import { getSource, moveSourceToBulk, sourceForAudit } from "@/lib/sources/store";
import type { ActionResult } from "./orders";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A YYYY-MM-DD day stored as UTC midday, the same way bulk orders store it. */
function dayToInstant(day: string): Date | null {
  if (!DAY_RE.test(day)) return null;
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d, 12));
  return Number.isNaN(at.getTime()) ? null : at;
}

function revalidateOrders(orderCode?: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/orders/failed");
  if (orderCode) revalidatePath(`/admin/orders/${orderCode}`);
}

const editSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(100_000),
  total: z.coerce.number().min(0).max(10_000_000),
  paidOn: z.string().regex(DAY_RE).optional(),
});

/**
 * Correct a site order: how many accounts, what was paid, and (for a paid
 * order) the day it was paid, which decides which period the Overview counts
 * it in. The unit price follows from the new total so the order page adds up.
 */
export async function updateSiteOrder(
  orderId: string,
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = editSchema.safeParse({
    quantity: formData.get("quantity"),
    total: formData.get("total"),
    paidOn: formData.get("paidOn") || undefined,
  });
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    const friendly: Record<string, string> = {
      quantity: "Enter how many accounts (a whole number).",
      total: "Enter the amount paid in dollars.",
      paidOn: "Pick the day it was paid.",
    };
    return { ok: false, error: friendly[field] ?? "Check the form." };
  }
  const { quantity, total, paidOn } = parsed.data;

  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order no longer exists." };

  const totalCents = Math.round(total * 100);
  // Keep the exact paid moment unless the day itself was changed.
  let paidAt = order.paidAt;
  const currentDay = shopDateString(order.paidAt ?? order.createdAt);
  if (paidOn && paidOn !== currentDay) {
    if (paidOn > shopToday()) return { ok: false, error: "The paid date can't be in the future." };
    const at = dayToInstant(paidOn);
    if (!at) return { ok: false, error: "Pick the day it was paid." };
    paidAt = at;
  }

  const result = await db.transaction((tx) =>
    applyOrderEdit(tx, orderId, { quantity, totalCents, paidAt }),
  );
  if (!result.ok) return result;

  await audit({
    actorUserId: admin.id,
    action: "order.edited",
    entityType: "order",
    entityId: orderId,
    metadata: {
      orderCode: order.orderCode,
      before: {
        quantity: order.quantity,
        totalCents: order.totalCents,
        paidAt: order.paidAt?.toISOString() ?? null,
      },
      after: { quantity, totalCents, paidAt: paidAt?.toISOString() ?? null },
    },
  });

  revalidateOrders(order.orderCode);
  return { ok: true };
}

type DeleteCheck =
  | { ok: true; order: typeof orders.$inferSelect }
  | { ok: false; error: string };

/**
 * Only paid orders are managed here: an unpaid card checkout can still be
 * paid, and Remove on Awaiting payment already handles unpaid orders.
 */
async function checkDeletable(orderId: string): Promise<DeleteCheck> {
  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order was already removed." };
  if (order.paymentStatus !== "paid" && order.paymentStatus !== "refunded") {
    return { ok: false, error: "Only paid orders can be deleted or moved here." };
  }
  if (await commissionPaidOut(db, orderId)) {
    return {
      ok: false,
      error: "A commission on this order was already paid out, so it can't be deleted.",
    };
  }
  return { ok: true, order };
}

/** Permanently delete a site order (a test, a duplicate, a mistake). */
export async function deleteSiteOrder(orderId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const check = await checkDeletable(orderId);
  if (!check.ok) return check;
  const { order } = check;

  const saleSource = await db.transaction(async (tx) => {
    const src = await getSource(tx, { kind: "order", id: orderId });
    await deleteOrderRows(tx, orderId);
    return sourceForAudit(src);
  });

  await audit({
    actorUserId: admin.id,
    action: "order.deleted",
    entityType: "order",
    entityId: orderId,
    metadata: {
      orderCode: order.orderCode,
      totalCents: order.totalCents,
      quantity: order.quantity,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      paidAt: order.paidAt?.toISOString() ?? null,
      saleSource,
    },
  });

  revalidateOrders(order.orderCode);
  return { ok: true };
}

const moveSchema = z.object({
  coachName: z.string().trim().min(1).max(200),
  accounts: z.coerce.number().int().min(1).max(1_000_000),
  revenue: z.coerce.number().min(0).max(100_000_000),
  profit: z.coerce.number().min(-100_000_000).max(100_000_000),
  soldOn: z.string().regex(DAY_RE),
  notes: z.string().trim().max(2000).optional(),
});

/**
 * Turn a site order into a bulk order: the bulk order is created and the site
 * order removed in one step, so the sale is counted once, not twice. Where
 * the sale came from moves with it; the form can't change it here.
 */
export async function moveOrderToBulk(
  orderId: string,
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = moveSchema.safeParse({
    coachName: formData.get("coachName"),
    accounts: formData.get("accounts"),
    revenue: formData.get("revenue"),
    profit: formData.get("profit"),
    soldOn: formData.get("soldOn"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    const friendly: Record<string, string> = {
      coachName: "Enter the coach's name.",
      accounts: "Enter how many accounts were supplied (a whole number).",
      revenue: "Enter the revenue in dollars.",
      profit: "Enter the profit in dollars.",
      soldOn: "Pick the date of the sale.",
    };
    return { ok: false, error: friendly[field] ?? "Check the form." };
  }
  const { coachName, accounts, revenue, profit, soldOn, notes } = parsed.data;
  const soldAt = dayToInstant(soldOn);
  if (!soldAt) return { ok: false, error: "Pick the date of the sale." };

  const check = await checkDeletable(orderId);
  if (!check.ok) return check;
  const { order } = check;

  const bulkId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(bulkSales)
      .values({
        coachName,
        accounts,
        revenueCents: Math.round(revenue * 100),
        profitCents: Math.round(profit * 100),
        soldAt,
        notes: notes || null,
        createdBy: admin.id,
      })
      .returning({ id: bulkSales.id });
    await moveSourceToBulk(tx, order, row.id);
    await deleteOrderRows(tx, orderId);
    return row.id;
  });

  await audit({
    actorUserId: admin.id,
    action: "order.moved_to_bulk",
    entityType: "order",
    entityId: orderId,
    metadata: {
      orderCode: order.orderCode,
      bulkSaleId: bulkId,
      coachName,
      accounts,
      revenue,
      profit,
      soldOn,
    },
  });

  revalidateOrders(order.orderCode);
  return { ok: true };
}
