"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { replacements } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import type { ActionResult } from "./orders";

// New replacements are recorded from inventory (src/actions/admin/slots.ts)
// at the replacement account's actual cost. The flat $180 entry is gone;
// older entries keep the cost they were saved with.

/**
 * Removes an older hand-logged replacement entry. Entries recorded from
 * inventory are undone on the account itself (Unassign), not here.
 */
export async function deleteReplacement(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const [removed] = await db
    .delete(replacements)
    .where(and(eq(replacements.id, id), isNull(replacements.slotId)))
    .returning({ id: replacements.id });
  if (!removed) return { ok: false, error: "That entry was already removed, or it comes from inventory." };

  await audit({
    actorUserId: admin.id,
    action: "replacement.delete",
    entityType: "replacement",
    entityId: id,
  });

  revalidatePath("/admin");
  revalidatePath("/admin/records");
  return { ok: true };
}
