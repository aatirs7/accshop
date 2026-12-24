"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { deliverySettings } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import type { ActionResult } from "./orders";

const input = z
  .object({
    minDays: z.coerce.number().int().min(0).max(60),
    maxDays: z.coerce.number().int().min(1).max(60),
    capacity: z.union([z.literal("").transform(() => null), z.coerce.number().int().min(0).max(10_000)]),
    accepting: z.enum(["yes", "no"]),
  })
  .refine((v) => v.minDays <= v.maxDays);

export async function saveDeliveryWindow(formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin();
  const p = input.safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, error: "Use whole days, with the first number not above the second." };
  const values = { minDays: p.data.minDays, maxDays: p.data.maxDays, capacity: p.data.capacity, accepting: p.data.accepting === "yes", updatedBy: admin.id, updatedAt: new Date() };
  await db.insert(deliverySettings).values({ id: "main", ...values }).onConflictDoUpdate({ target: deliverySettings.id, set: values });
  await audit({ actorUserId: admin.id, action: "delivery_window.saved", entityType: "settings", entityId: "delivery", metadata: { minDays: values.minDays, maxDays: values.maxDays, capacity: values.capacity, accepting: values.accepting } });
  revalidatePath("/", "layout");
  return { ok: true };
}
