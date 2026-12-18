"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { fulfilledDateToInstant } from "@/lib/orders/status";
import {
  assignStock,
  markAccountDelivered,
  markDuplicateReviewed,
  parseSlotRef,
  recordReplacement,
  setSlotRecipient,
  setStockUnitCost,
  setUpSlots,
  unassignStock,
} from "@/lib/inventory/slots";
import type { ActionResult } from "./orders";

// None of these send email or messages. Delivery stays manual.

function refresh() {
  // Order pages, manual/bulk account pages, inventory counts and the Overview
  // all read what these change.
  revalidatePath("/admin", "layout");
}

const key = z.string().trim().min(8).max(100).optional();
const id = z.string().trim().min(1).max(64);

export async function assignStockAction(ref: string, stockAccountId: string, requestKey?: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = parseSlotRef(ref);
  const s = id.safeParse(stockAccountId);
  const k = key.safeParse(requestKey);
  if (!r || !s.success || !k.success) return { ok: false, error: "Pick a stock account." };
  const res = await assignStock(db, { ref: r, stockAccountId: s.data, actorUserId: admin.id, idempotencyKey: k.data });
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "stock_account.assigned", entityType: "stock_account", entityId: s.data, metadata: { slotId: res.slotId } });
  }
  refresh();
  return { ok: true };
}

export async function unassignStockAction(ref: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = parseSlotRef(ref);
  if (!r) return { ok: false, error: "Unknown account." };
  const res = await unassignStock(db, { ref: r, actorUserId: admin.id });
  if (!res.ok) return res;
  await audit({ actorUserId: admin.id, action: "stock_account.unassigned", entityType: "account_slot", entityId: res.slotId });
  refresh();
  return { ok: true };
}

/** Records the day one account reached its recipient (starts its warranty). */
export async function markAccountDeliveredAction(ref: string, day: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = parseSlotRef(ref);
  const at = fulfilledDateToInstant(day);
  if (!r) return { ok: false, error: "Unknown account." };
  if (!at) return { ok: false, error: "Pick a valid date that isn't in the future." };
  const res = await markAccountDelivered(db, { ref: r, at });
  if (!res.ok) return res;
  if (res.already) return { ok: true }; // same day as before: nothing changed
  await audit({ actorUserId: admin.id, action: "account.delivered_marked", entityType: "deliverableId" in r ? "deliverable" : "account_slot", entityId: "deliverableId" in r ? r.deliverableId : r.slotId, metadata: { day } });
  refresh();
  return { ok: true };
}

export async function replaceAccountAction(ref: string, stockAccountId: string, requestKey?: string, note?: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = parseSlotRef(ref);
  const s = id.safeParse(stockAccountId);
  const k = key.safeParse(requestKey);
  if (!r || !s.success || !k.success) return { ok: false, error: "Pick the account being replaced and a stock account." };
  const res = await recordReplacement(db, {
    original: r,
    stockAccountId: s.data,
    actorUserId: admin.id,
    idempotencyKey: k.data,
    note: note?.trim().slice(0, 500) || null,
  });
  if (!res.ok) return res;
  if (!res.already) {
    await audit({ actorUserId: admin.id, action: "account.replaced", entityType: "account_slot", entityId: res.slotId, metadata: { stockAccountId: s.data } });
  }
  refresh();
  return { ok: true };
}

/** Same as replaceAccountAction, from the Overview form. */
export async function replaceFromOverview(formData: FormData): Promise<ActionResult> {
  return replaceAccountAction(
    String(formData.get("original") ?? ""),
    String(formData.get("stockAccountId") ?? ""),
    String(formData.get("requestKey") ?? "") || undefined,
    String(formData.get("notes") ?? ""),
  );
}

export async function setUpSlotsAction(kind: "manual" | "bulk", parentId: string, count: number): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (kind !== "manual" && kind !== "bulk") return { ok: false, error: "Unknown order." };
  const res = await setUpSlots(db, { kind, parentId, count: Number(count) });
  if (!res.ok) return res;
  await audit({ actorUserId: admin.id, action: "account_slots.set_up", entityType: kind === "bulk" ? "bulk_sale" : "manual_order", entityId: parentId, metadata: { count } });
  refresh();
  return { ok: true };
}

export async function setSlotRecipientAction(slotId: string, recipient: string): Promise<ActionResult> {
  await requireAdmin();
  const ok = await setSlotRecipient(db, slotId, String(recipient ?? ""));
  if (!ok) return { ok: false, error: "That account slot no longer exists." };
  refresh();
  return { ok: true };
}

export async function setStockUnitCostAction(stockId: string, dollars: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const n = Number(String(dollars).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 100_000) return { ok: false, error: "Enter a cost in dollars, like 210." };
  const cents = Math.round(n * 100);
  const ok = await setStockUnitCost(db, stockId, cents);
  if (!ok) return { ok: false, error: "The cost can only change before the account is assigned." };
  await audit({ actorUserId: admin.id, action: "stock_account.unit_cost_set", entityType: "stock_account", entityId: stockId, metadata: { cents } });
  refresh();
  return { ok: true };
}

export async function markDuplicateReviewedAction(replacementId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const ok = await markDuplicateReviewed(db, replacementId, admin.id);
  if (!ok) return { ok: false, error: "Already reviewed." };
  await audit({ actorUserId: admin.id, action: "replacement.duplicate_reviewed", entityType: "replacement", entityId: replacementId });
  refresh();
  return { ok: true };
}
