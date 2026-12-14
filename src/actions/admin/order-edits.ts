"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditLogs, bulkSales, orders } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import {
  applyOrderEdit,
  commissionPaidOut,
  removeOrder,
  restoreOrder,
} from "@/lib/orders/admin-edits";
import { shopDateString, shopToday } from "@/lib/orders/status";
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

/**
 * Remove a site order (a test, a duplicate, a mistake). Nothing is destroyed:
 * it moves to Failed / incomplete under "Removed orders" and stops counting
 * in revenue and profit, and it can be restored from there.
 */
export async function deleteSiteOrder(orderId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order was already removed." };

  const result = await db.transaction((tx) => removeOrder(tx, orderId));
  if (!result.ok) return result;

  await audit({
    actorUserId: admin.id,
    action: "order.removed",
    entityType: "order",
    entityId: orderId,
    metadata: {
      orderCode: order.orderCode,
      from: result.from,
      totalCents: order.totalCents,
      quantity: order.quantity,
      paymentMethod: order.paymentMethod,
      paidAt: order.paidAt?.toISOString() ?? null,
    },
  });

  revalidateOrders(order.orderCode);
  return { ok: true };
}

/**
 * Put a removed order back. An order that was moved into bulk orders stays
 * removed, because its sale is already counted there.
 */
export async function restoreSiteOrder(orderId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order no longer exists." };

  const [last] = await db
    .select({ action: auditLogs.action, metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityType, "order"),
        eq(auditLogs.entityId, orderId),
        inArray(auditLogs.action, ["order.removed", "order.moved_to_bulk", "order.restored"]),
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  if (last?.action === "order.moved_to_bulk") {
    return {
      ok: false,
      error: "This order was moved into bulk orders, so it already counts there. Delete that bulk order first if it was a mistake.",
    };
  }
  const from = (last?.metadata as { from?: string } | null)?.from;
  const to = from === "refunded" ? "refunded" : "paid";

  const result = await db.transaction((tx) => restoreOrder(tx, orderId, to));
  if (!result.ok) return result;

  await audit({
    actorUserId: admin.id,
    action: "order.restored",
    entityType: "order",
    entityId: orderId,
    metadata: { orderCode: order.orderCode, to },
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
 * order removed (kept on Failed / incomplete, not destroyed) in one step, so
 * the sale is counted once, not twice.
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

  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) return { ok: false, error: "That order was already removed." };
  if (await commissionPaidOut(db, orderId)) {
    return {
      ok: false,
      error: "A commission on this order was already paid out, so it can't be moved.",
    };
  }

  type MoveResult = { ok: true; bulkId: string } | { ok: false; error: string };
  const moved = await db.transaction(async (tx): Promise<MoveResult> => {
    // Take the site order off the books first, so a refusal adds no bulk order.
    const removed = await removeOrder(tx, orderId);
    if (!removed.ok) return removed;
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
    return { ok: true, bulkId: row.id };
  });
  if (!moved.ok) return moved;
  const bulkId = moved.bulkId;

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
