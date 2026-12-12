import { eq, inArray } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  affiliateCommissions,
  commissions,
  deliverables,
  orders,
  payments,
  stockAccounts,
  warrantyClaims,
} from "@/lib/db/schema";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Remove an order and every row that points at it, inside the caller's
 * transaction. Its accounts (and their credentials) cascade. Inventory
 * accounts handed out on it stay marked used, since the buyer may still have
 * them; only their link to the order is cleared.
 */
export async function deleteOrderRows(tx: Tx, orderId: string) {
  await tx
    .update(stockAccounts)
    .set({ usedByDeliverableId: null })
    .where(
      inArray(
        stockAccounts.usedByDeliverableId,
        tx
          .select({ id: deliverables.id })
          .from(deliverables)
          .where(eq(deliverables.orderId, orderId)),
      ),
    );
  await tx.delete(warrantyClaims).where(eq(warrantyClaims.orderId, orderId));
  await tx.delete(affiliateCommissions).where(eq(affiliateCommissions.orderId, orderId));
  await tx.delete(commissions).where(eq(commissions.orderId, orderId));
  await tx.delete(payments).where(eq(payments.orderId, orderId));
  await tx.delete(orders).where(eq(orders.id, orderId));
}
