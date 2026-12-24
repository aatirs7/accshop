import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { deliverables, warrantyClaims } from "@/lib/db/schema";
import { warrantyStartForDeliverable } from "@/lib/inventory/slots";
import { warrantyState } from "@/lib/orders/status";

type Unit = Pick<typeof deliverables.$inferSelect, "id" | "orderId" | "deliveredAt" | "replacesDeliverableId">;

/**
 * Saves a claim for one account, or says why not. The rules are the same
 * however it was filed. The account is locked while it is checked, so pressing
 * twice, or two browsers at once, still makes one claim.
 */
export async function fileClaim(db: Database, unit: Unit, orderCreatedAt: Date, userId: string, reason: string): Promise<{ id: string } | { error: string }> {
  const warranty = warrantyState(await warrantyStartForDeliverable(db, unit, orderCreatedAt));
  if (warranty.status === "expired") return { error: "The 14-day warranty on this account has expired." };
  if (warranty.status !== "active") return { error: "Warranty starts once the account is delivered." };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from deliverables where id = ${unit.id} for update`);
    const [open] = await tx
      .select({ id: warrantyClaims.id })
      .from(warrantyClaims)
      .where(and(eq(warrantyClaims.deliverableId, unit.id), inArray(warrantyClaims.status, ["open", "in_review"])));
    if (open) return { error: "There's already an open claim for this account." };
    const [claim] = await tx.insert(warrantyClaims).values({ deliverableId: unit.id, orderId: unit.orderId, userId, reason }).returning({ id: warrantyClaims.id });
    return claim;
  });
}
