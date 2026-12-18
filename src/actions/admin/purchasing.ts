"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { PAYMENT_KINDS, UNIT_OUTCOMES, dollarsToCents, type PaymentKind, type UnitOutcome } from "@/lib/purchasing/math";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  editPurchaseOrder,
  markOrdered,
  recordPayment,
  recordReceipt,
  recordUnitOutcome,
  reversePayment,
} from "@/lib/purchasing/store";
import { setLowStockThreshold } from "@/lib/finance/reports";

// Records only. Nothing here pays anyone, contacts a bank or messages a
// supplier; the supplier's own page never shows any of it.

export type PurchasingResult = { ok: true; id?: string } | { ok: false; error: string; duplicate?: boolean };

function refresh() {
  revalidatePath("/admin/purchasing", "layout");
  revalidatePath("/admin/suppliers");
  revalidatePath("/admin/inventory");
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);
const key = z.string().trim().min(8).max(100).optional();
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/);

const poForm = z.object({
  supplierId: z.string().trim().min(1).max(64),
  units: z.coerce.number().int().min(1).max(10_000),
  unitPrice: z.string(),
  paymentTerms: z.enum(["prepay", "after_receipt"]),
  expectedOn: z.string().trim().max(10).transform((v) => v || null),
  notes: text(2000),
  isTest: z.string().optional(),
  requestKey: key,
});

export async function createPurchaseOrderAction(formData: FormData): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const p = poForm.safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, error: "Fill in supplier, units (1 to 10,000) and terms." };
  const unitPriceCents = dollarsToCents(p.data.unitPrice);
  if (unitPriceCents == null) return { ok: false, error: "Enter the agreed price per unit, like 210." };
  const res = await createPurchaseOrder(db, {
    supplierId: p.data.supplierId,
    units: p.data.units,
    unitPriceCents,
    paymentTerms: p.data.paymentTerms,
    expectedOn: p.data.expectedOn,
    notes: p.data.notes,
    isTest: p.data.isTest === "1",
    actorUserId: admin.id,
    idempotencyKey: p.data.requestKey,
  });
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "purchase_order.created", entityType: "purchase_order", entityId: res.id, metadata: { reference: res.reference } });
  }
  refresh();
  return { ok: true, id: res.id };
}

export async function editPurchaseOrderAction(poId: string, formData: FormData): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const p = poForm.omit({ supplierId: true, requestKey: true, isTest: true }).safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, error: "Check units, price and terms." };
  const unitPriceCents = dollarsToCents(p.data.unitPrice);
  if (unitPriceCents == null) return { ok: false, error: "Enter the agreed price per unit, like 210." };
  const res = await editPurchaseOrder(
    db,
    poId,
    { units: p.data.units, unitPriceCents, paymentTerms: p.data.paymentTerms, expectedOn: p.data.expectedOn, notes: p.data.notes },
    admin.id,
  );
  if (!res.ok) return res;
  if (!res.already) await audit({ actorUserId: admin.id, action: "purchase_order.edited", entityType: "purchase_order", entityId: poId });
  refresh();
  return { ok: true };
}

export async function markOrderedAction(poId: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const res = await markOrdered(db, poId, admin.id);
  if (!res.ok) return res;
  await audit({ actorUserId: admin.id, action: "purchase_order.ordered", entityType: "purchase_order", entityId: poId });
  refresh();
  return { ok: true };
}

export async function cancelPurchaseOrderAction(poId: string, reason: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const r = z.string().trim().min(3).max(500).safeParse(reason);
  if (!r.success) return { ok: false, error: "Write a short reason (3 to 500 characters)." };
  const res = await cancelPurchaseOrder(db, poId, r.data, admin.id);
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "purchase_order.cancelled", entityType: "purchase_order", entityId: poId, metadata: { unitsCancelled: res.unitsCancelled } });
  }
  refresh();
  return { ok: true };
}

export async function recordReceiptAction(poId: string, stockAccountIds: string[], receivedOn: string, note: string, requestKey?: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const ids = z.array(z.string().trim().min(1).max(64)).min(1).max(500).safeParse(stockAccountIds);
  const d = day.safeParse(receivedOn);
  const k = key.safeParse(requestKey);
  if (!ids.success || !d.success || !k.success) return { ok: false, error: "Pick the accounts that arrived and the day." };
  const res = await recordReceipt(db, {
    poId,
    stockAccountIds: ids.data,
    receivedOn: d.data,
    note: String(note ?? "").trim().slice(0, 1000) || null,
    actorUserId: admin.id,
    idempotencyKey: k.data,
  });
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "purchase_order.receipt_recorded", entityType: "purchase_order", entityId: poId, metadata: { receiptId: res.receiptId, units: res.linked } });
  }
  refresh();
  return { ok: true };
}

export async function recordUnitOutcomeAction(poId: string, stockAccountId: string, outcome: string, note: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  if (!(UNIT_OUTCOMES as readonly string[]).includes(outcome)) return { ok: false, error: "Pick what happens to this unit." };
  const res = await recordUnitOutcome(db, {
    poId,
    stockAccountId,
    outcome: outcome as UnitOutcome,
    note: String(note ?? "").trim().slice(0, 500) || null,
    actorUserId: admin.id,
  });
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "purchase_order.unit_outcome", entityType: "purchase_order", entityId: poId, metadata: { stockAccountId, outcome } });
  }
  refresh();
  return { ok: true };
}

const paymentForm = z.object({
  supplierId: z.string().trim().min(1).max(64),
  purchaseOrderId: z.string().trim().max(64).transform((v) => v || null),
  kind: z.string(),
  amount: z.string(),
  method: text(60),
  reference: text(120),
  paidOn: day,
  note: text(1000),
  separate: z.string().optional(),
  requestKey: key,
});

export async function recordPaymentAction(formData: FormData): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const p = paymentForm.safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, error: "Fill in supplier, kind, amount and date." };
  if (!(PAYMENT_KINDS as readonly string[]).includes(p.data.kind)) return { ok: false, error: "Pick what kind of entry this is." };
  const amountCents = dollarsToCents(p.data.amount);
  if (amountCents == null) return { ok: false, error: "Enter the amount in US dollars, like 1050." };
  const res = await recordPayment(db, {
    supplierId: p.data.supplierId,
    purchaseOrderId: p.data.purchaseOrderId,
    kind: p.data.kind as PaymentKind,
    amountCents,
    method: p.data.method,
    reference: p.data.reference,
    paidOn: p.data.paidOn,
    note: p.data.note,
    confirmedNotDuplicate: p.data.separate === "1",
    actorUserId: admin.id,
    idempotencyKey: p.data.requestKey,
  });
  if (!res.ok) return { ok: false, error: res.error, duplicate: "duplicateOf" in res };
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "supplier_payment.recorded", entityType: "supplier_payment", entityId: res.id, metadata: { kind: p.data.kind, amountCents } });
  }
  refresh();
  return { ok: true, id: res.id };
}

export async function reversePaymentAction(paymentId: string, reason: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const r = z.string().trim().min(3).max(500).safeParse(reason);
  if (!r.success) return { ok: false, error: "Write a short reason (3 to 500 characters)." };
  const res = await reversePayment(db, paymentId, r.data, admin.id);
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "supplier_payment.reversed", entityType: "supplier_payment", entityId: paymentId, metadata: { reversalId: res.id } });
  }
  refresh();
  return { ok: true };
}

/** Low-stock threshold for one product. Alerts are shown in the admin only. */
export async function setLowStockThresholdAction(productId: string, value: string): Promise<PurchasingResult> {
  const admin = await requireAdmin();
  const n = Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0 || n > 10_000) return { ok: false, error: "Enter a whole number of accounts, 0 to turn the alert off." };
  const ok = await setLowStockThreshold(db, String(productId), n, admin.id);
  if (!ok) return { ok: false, error: "Unknown product." };
  await audit({ actorUserId: admin.id, action: "stock_threshold.set", entityType: "product", entityId: productId, metadata: { minReady: n } });
  revalidatePath("/admin", "layout");
  return { ok: true };
}
