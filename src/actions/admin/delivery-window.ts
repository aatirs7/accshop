"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { deliverySettings } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { hoursWindow } from "@/lib/delivery-window";
import type { ActionResult } from "./orders";

const input = z
  .object({
    maxHours: z.coerce.number().int().min(1).max(240),
    targetMinHours: z.coerce.number().int().min(1).max(240),
    targetMaxHours: z.coerce.number().int().min(1).max(240),
    capacity: z.union([z.literal("").transform(() => null), z.coerce.number().int().min(0).max(10_000)]),
    accepting: z.enum(["yes", "no"]),
  })
  .refine((v) => v.targetMinHours <= v.targetMaxHours && v.targetMaxHours <= v.maxHours);

export async function saveDeliveryWindow(formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin();
  const p = input.safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, error: "Use whole hours. The target must fit inside the promise." };
  const { maxHours, targetMinHours, targetMaxHours } = p.data;
  const { minDays, maxDays } = hoursWindow(maxHours);
  const values = { minDays, maxDays, maxHours, targetMinHours, targetMaxHours, capacity: p.data.capacity, accepting: p.data.accepting === "yes", updatedBy: admin.id, updatedAt: new Date() };
  await db.insert(deliverySettings).values({ id: "main", ...values }).onConflictDoUpdate({ target: deliverySettings.id, set: values });
  await audit({ actorUserId: admin.id, action: "delivery_window.saved", entityType: "settings", entityId: "delivery", metadata: { maxHours, targetMinHours, targetMaxHours, capacity: values.capacity, accepting: values.accepting } });
  revalidatePath("/", "layout");
  return { ok: true };
}
