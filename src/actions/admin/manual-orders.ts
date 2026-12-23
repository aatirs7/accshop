"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { manualOrders, suppliers } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { SourceRefusal, changeSource, getSource, insertChosenSource, parseSourceForm, sourceForAudit } from "@/lib/sources/store";
import type { ActionResult } from "./orders";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const manualOrderSchema = z.object({
  customerName: z.string().trim().min(1, "Enter the customer's name.").max(200),
  amount: z.coerce.number().min(0).max(100_000_000),
  // Optional: left blank when the owner is only tracking the sale amount.
  profit: z.coerce.number().min(-100_000_000).max(100_000_000).optional(),
  soldOn: z.string().regex(DAY_RE, "Pick the date of the order."),
  notes: z.string().trim().max(2000).optional(),
  accounts: z.coerce.number().int().min(1).max(500).optional(),
  supplierId: z.string().trim().max(100).optional(),
});

type ManualOrderInput = {
  customerName: string;
  amountCents: number;
  profitCents: number;
  profitEntered: boolean;
  // Left out when the form didn't send them, so an edit never clears them.
  accounts?: number;
  supplierId?: string | null;
  soldAt: Date;
  notes: string | null;
  // Kept in dollars for the audit log.
  amount: number;
  profit: number | null;
  soldOn: string;
};

/** Validate the manual-order form; shared by add and edit. */
function parseManualOrder(
  formData: FormData,
): { ok: true; data: ManualOrderInput } | { ok: false; error: string } {
  const rawProfit = String(formData.get("profit") ?? "").trim();
  const parsed = manualOrderSchema.safeParse({
    customerName: formData.get("customerName"),
    amount: formData.get("amount"),
    profit: rawProfit === "" ? undefined : rawProfit,
    soldOn: formData.get("soldOn"),
    notes: formData.get("notes") ?? undefined,
    accounts: String(formData.get("accounts") ?? "").trim() || undefined,
    supplierId: String(formData.get("supplierId") ?? "").trim() || undefined,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? "");
    const friendly: Record<string, string> = {
      customerName: "Enter the customer's name.",
      amount: "Enter the order amount in dollars.",
      profit: "Enter the profit in dollars, or leave it blank.",
      soldOn: "Pick the date of the order.",
      accounts: "Enter how many accounts were sold (1 to 500).",
    };
    return { ok: false, error: friendly[field] ?? issue?.message ?? "Check the form." };
  }
  const { customerName, amount, profit, soldOn, notes, accounts, supplierId } = parsed.data;

  // Store the chosen day as a UTC timestamp so it sorts and filters
  // consistently no matter which timezone the server runs in.
  const [y, m, d] = soldOn.split("-").map(Number);
  const soldAt = new Date(Date.UTC(y, m - 1, d, 12));
  if (Number.isNaN(soldAt.getTime())) {
    return { ok: false, error: "Pick the date of the order." };
  }

  return {
    ok: true,
    data: {
      customerName,
      amountCents: Math.round(amount * 100),
      profitCents: Math.round((profit ?? 0) * 100),
      profitEntered: profit != null,
      ...(accounts != null ? { accounts } : {}),
      ...(formData.has("supplierId") ? { supplierId: supplierId ?? null } : {}),
      soldAt,
      notes: notes || null,
      amount,
      profit: profit ?? null,
      soldOn,
    },
  };
}

async function supplierExists(id: string | null | undefined): Promise<boolean> {
  if (!id) return true;
  const [s] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, id));
  return Boolean(s);
}

/** Every page that shows this order's figures. */
function revalidateManual(id: string) {
  for (const p of ["/admin", "/admin/finances", "/admin/records", "/admin/purchasing/finance", `/admin/allocations/manual/${id}`]) revalidatePath(p);
}

/**
 * Record a single order the owner took by hand, outside of checkout. The
 * amount is typed in as dollars; the Overview adds it to the paid-order and
 * bulk-order numbers for whichever period is selected.
 */
export async function addManualOrder(formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = parseManualOrder(formData);
  if (!parsed.ok) return parsed;
  const { amount, profit, soldOn, ...values } = parsed.data;
  if (!(await supplierExists(values.supplierId))) return { ok: false, error: "Pick a supplier from the list." };

  const src = parseSourceForm(formData);
  if (!src.ok) return src;

  let row: { id: string };
  try {
    row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(manualOrders)
        .values({ ...values, createdBy: admin.id })
        .returning({ id: manualOrders.id });
      await insertChosenSource(tx, { kind: "manual", id: made.id }, src.choice, admin.id);
      return made;
    });
  } catch (e) {
    if (e instanceof SourceRefusal) return { ok: false, error: e.message };
    throw e;
  }

  await audit({
    actorUserId: admin.id,
    action: "manual_order.add",
    entityType: "manual_order",
    entityId: row.id,
    metadata: { customerName: values.customerName, amount, profit, soldOn, accounts: values.accounts, supplierId: values.supplierId },
  });

  revalidateManual(row.id);
  return { ok: true };
}

/** Correct a manual order that was already logged. */
export async function updateManualOrder(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = parseManualOrder(formData);
  if (!parsed.ok) return parsed;
  const { amount, profit, soldOn, ...values } = parsed.data;
  if (!(await supplierExists(values.supplierId))) return { ok: false, error: "Pick a supplier from the list." };

  const src = parseSourceForm(formData);
  if (!src.ok) return src;

  let updated: { id: string } | undefined;
  try {
    updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(manualOrders)
        .set(values)
        .where(eq(manualOrders.id, id))
        .returning({ id: manualOrders.id });
      if (row && src.choice) await changeSource(tx, { kind: "manual", id }, src.choice, admin.id);
      return row;
    });
  } catch (e) {
    if (e instanceof SourceRefusal) return { ok: false, error: e.message };
    throw e;
  }
  if (!updated) return { ok: false, error: "That entry no longer exists." };

  await audit({
    actorUserId: admin.id,
    action: "manual_order.update",
    entityType: "manual_order",
    entityId: id,
    metadata: { customerName: values.customerName, amount, profit, soldOn, accounts: values.accounts, supplierId: values.supplierId },
  });

  revalidateManual(id);
  return { ok: true };
}

export async function deleteManualOrder(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const saleSource = sourceForAudit(await getSource(db, { kind: "manual", id }));
  const [removed] = await db
    .delete(manualOrders)
    .where(eq(manualOrders.id, id))
    .returning({ id: manualOrders.id, customerName: manualOrders.customerName });
  if (!removed) return { ok: false, error: "That entry was already removed." };

  await audit({
    actorUserId: admin.id,
    action: "manual_order.delete",
    entityType: "manual_order",
    entityId: id,
    metadata: { customerName: removed.customerName, saleSource },
  });

  revalidateManual(id);
  return { ok: true };
}
