"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { bulkSales } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { SourceRefusal, changeSource, getSource, insertChosenSource, parseSourceForm, sourceForAudit } from "@/lib/sources/store";
import type { ActionResult } from "./orders";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const bulkSaleSchema = z.object({
  coachName: z.string().trim().min(1, "Enter the coach's name.").max(200),
  accounts: z.coerce.number().int().min(1).max(1_000_000),
  revenue: z.coerce.number().min(0).max(100_000_000),
  profit: z.coerce.number().min(-100_000_000).max(100_000_000),
  soldOn: z.string().regex(DAY_RE, "Pick the date of the sale."),
  notes: z.string().trim().max(2000).optional(),
});

type BulkSaleInput = {
  coachName: string;
  accounts: number;
  revenueCents: number;
  profitCents: number;
  soldAt: Date;
  notes: string | null;
  // Kept in dollars for the audit log.
  revenue: number;
  profit: number;
  soldOn: string;
};

/** Validate the bulk-order form; shared by add and edit. */
function parseBulkSale(
  formData: FormData,
): { ok: true; data: BulkSaleInput } | { ok: false; error: string } {
  const parsed = bulkSaleSchema.safeParse({
    coachName: formData.get("coachName"),
    accounts: formData.get("accounts"),
    revenue: formData.get("revenue"),
    profit: formData.get("profit"),
    soldOn: formData.get("soldOn"),
    notes: formData.get("notes") ?? undefined,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? "");
    const friendly: Record<string, string> = {
      coachName: "Enter the coach's name.",
      accounts: "Enter how many accounts were supplied (a whole number).",
      revenue: "Enter the revenue in dollars.",
      profit: "Enter the profit in dollars.",
      soldOn: "Pick the date of the sale.",
    };
    return { ok: false, error: friendly[field] ?? issue?.message ?? "Check the form." };
  }
  const { coachName, accounts, revenue, profit, soldOn, notes } = parsed.data;

  // Store the chosen day as a UTC timestamp so it sorts and filters
  // consistently no matter which timezone the server runs in.
  const [y, m, d] = soldOn.split("-").map(Number);
  const soldAt = new Date(Date.UTC(y, m - 1, d, 12));
  if (Number.isNaN(soldAt.getTime())) {
    return { ok: false, error: "Pick the date of the sale." };
  }

  return {
    ok: true,
    data: {
      coachName,
      accounts,
      revenueCents: Math.round(revenue * 100),
      profitCents: Math.round(profit * 100),
      soldAt,
      notes: notes || null,
      revenue,
      profit,
      soldOn,
    },
  };
}

/**
 * Record a bulk order the owner supplied directly to a coach, outside of
 * checkout. Revenue and profit are typed in as dollars; the Overview adds
 * them to the paid-order numbers for whichever period is selected.
 */
export async function addBulkSale(formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = parseBulkSale(formData);
  if (!parsed.ok) return parsed;
  const { coachName, accounts, revenueCents, profitCents, soldAt, notes, revenue, profit, soldOn } =
    parsed.data;

  const src = parseSourceForm(formData);
  if (!src.ok) return src;

  let row: { id: string };
  try {
    row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(bulkSales)
        .values({
          coachName,
          accounts,
          revenueCents,
          profitCents,
          soldAt,
          notes,
          createdBy: admin.id,
        })
        .returning({ id: bulkSales.id });
      await insertChosenSource(tx, { kind: "bulk", id: made.id }, src.choice, admin.id);
      return made;
    });
  } catch (e) {
    if (e instanceof SourceRefusal) return { ok: false, error: e.message };
    throw e;
  }

  await audit({
    actorUserId: admin.id,
    action: "bulk_sale.add",
    entityType: "bulk_sale",
    entityId: row.id,
    metadata: { coachName, accounts, revenue, profit, soldOn },
  });

  revalidatePath("/admin");
  revalidatePath("/admin/records");
  return { ok: true };
}

/** Correct a bulk order that was already logged. */
export async function updateBulkSale(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = parseBulkSale(formData);
  if (!parsed.ok) return parsed;
  const { coachName, accounts, revenueCents, profitCents, soldAt, notes, revenue, profit, soldOn } =
    parsed.data;

  // A payment link order's quantity, price and total are locked, and its
  // date is the day it was paid.
  const [current] = await db.select({ status: bulkSales.paymentStatus }).from(bulkSales).where(eq(bulkSales.id, id));
  if (current?.status) {
    return { ok: false, error: "This bulk order was made from a payment link, so its accounts, revenue and date are locked." };
  }

  const src = parseSourceForm(formData);
  if (!src.ok) return src;

  let updated: { id: string } | undefined;
  try {
    updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(bulkSales)
        .set({ coachName, accounts, revenueCents, profitCents, soldAt, notes })
        .where(and(eq(bulkSales.id, id), isNull(bulkSales.paymentStatus)))
        .returning({ id: bulkSales.id });
      if (row && src.choice) await changeSource(tx, { kind: "bulk", id }, src.choice, admin.id);
      return row;
    });
  } catch (e) {
    if (e instanceof SourceRefusal) return { ok: false, error: e.message };
    throw e;
  }
  if (!updated) return { ok: false, error: "That entry no longer exists." };

  await audit({
    actorUserId: admin.id,
    action: "bulk_sale.update",
    entityType: "bulk_sale",
    entityId: id,
    metadata: { coachName, accounts, revenue, profit, soldOn },
  });

  revalidatePath("/admin");
  revalidatePath("/admin/records");
  return { ok: true };
}

export async function deleteBulkSale(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  // A payment link order keeps its record: a payment could still arrive on
  // it. Cancel the link on the order's page instead.
  const [current] = await db.select({ status: bulkSales.paymentStatus }).from(bulkSales).where(eq(bulkSales.id, id));
  if (current?.status) {
    return { ok: false, error: "This bulk order was made from a payment link, so it can't be removed. Cancel the link on its Accounts page instead." };
  }
  const saleSource = sourceForAudit(await getSource(db, { kind: "bulk", id }));
  const [removed] = await db
    .delete(bulkSales)
    .where(and(eq(bulkSales.id, id), isNull(bulkSales.paymentStatus)))
    .returning({ id: bulkSales.id, coachName: bulkSales.coachName });
  if (!removed) return { ok: false, error: "That entry was already removed." };

  await audit({
    actorUserId: admin.id,
    action: "bulk_sale.delete",
    entityType: "bulk_sale",
    entityId: id,
    metadata: { coachName: removed.coachName, saleSource },
  });

  revalidatePath("/admin");
  revalidatePath("/admin/records");
  return { ok: true };
}
