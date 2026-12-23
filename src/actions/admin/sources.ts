"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-helpers";
import { SourceRefusal, changeSource, createTag, parseSourceForm, setTagActive, type CreateTagResult, type SaleRef } from "@/lib/sources/store";
import type { ActionResult } from "./orders";

// Reporting only. Nothing here touches an order, its credit or a commission.

/** Correct where a sale came from, on the order's own page. */
export async function updateSaleSource(kind: SaleRef["kind"], id: string, formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (kind !== "order" && kind !== "bulk" && kind !== "manual") return { ok: false, error: "Unknown sale." };
  const parsed = parseSourceForm(formData);
  if (!parsed.ok) return parsed;
  const choice = parsed.choice;
  if (!choice) return { ok: false, error: "Pick where the sale came from, or Unknown." };
  try {
    await db.transaction((tx) => changeSource(tx, { kind, id: String(id) }, choice, admin.id));
  } catch (e) {
    if (e instanceof SourceRefusal) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export async function createSourceTag(formData: FormData): Promise<CreateTagResult> {
  const admin = await requireAdmin();
  const r = await createTag(db, { label: formData.get("label"), channel: formData.get("channel"), platform: formData.get("platform"), actorUserId: admin.id });
  if (r.ok) revalidatePath("/admin/sources");
  return r;
}

export async function setSourceTagActive(tag: string, active: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!(await setTagActive(db, String(tag), active === true, admin.id))) return { ok: false, error: "That link no longer exists." };
  revalidatePath("/admin/sources");
  return { ok: true };
}
