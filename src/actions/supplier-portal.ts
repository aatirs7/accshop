"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { products, suppliers } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { MAX_BATCH_ROWS } from "@/lib/inventory/intake";
import { saveIntakeBatch, type IntakeRowResult } from "@/lib/inventory/store";
import {
  SUBMIT_LIMIT,
  callerKey,
  isLockedOut,
  recentAttempts,
  recordAttempt,
} from "@/lib/inventory/throttle";

export type SupplierBatchResult =
  | { ok: true; results: IntakeRowResult[] }
  | { ok: false; error: string };

const batchSchema = z.object({
  token: z.string().min(1).max(200),
  productId: z.string().min(1).max(100),
  rows: z.array(z.unknown()).min(1).max(MAX_BATCH_ROWS),
});

/**
 * Lets a supplier load one or more accounts from their private link. No admin
 * login: gated by the unguessable token, with attempt limits per caller.
 * Secrets are encrypted before storage and never logged or returned.
 */
export async function submitStockBatch(input: unknown): Promise<SupplierBatchResult> {
  const parsed = batchSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: `Add between 1 and ${MAX_BATCH_ROWS} accounts.` };
  }
  const { token, productId, rows } = parsed.data;

  const key = await callerKey();
  if (await isLockedOut(key)) {
    return { ok: false, error: "Too many attempts. Try again in 15 minutes." };
  }
  if ((await recentAttempts(key, "supplier_portal.submit")) >= SUBMIT_LIMIT) {
    return { ok: false, error: "Too many submissions. Try again in 15 minutes." };
  }

  const supplier = await db.query.suppliers.findFirst({
    where: and(eq(suppliers.accessToken, token), eq(suppliers.active, true)),
    columns: { id: true },
  });
  if (!supplier) {
    await recordAttempt(key, "supplier_portal.bad_token");
    return { ok: false, error: "This link isn't active. Ask for a new one." };
  }
  await recordAttempt(key, "supplier_portal.submit");

  const product = await db.query.products.findFirst({
    where: and(eq(products.id, productId), eq(products.active, true)),
    columns: { id: true },
  });
  if (!product) return { ok: false, error: "Pick an account type." };

  const results = await saveIntakeBatch(db, { supplierId: supplier.id, productId: product.id, rows });

  const saved = results.filter((r) => r.ok);
  if (saved.length) {
    await audit({
      action: "stock_account.submitted",
      entityType: "supplier",
      entityId: supplier.id,
      // Ids and counts only, never values.
      metadata: {
        productId: product.id,
        stockIds: saved.map((r) => (r.ok ? r.id : null)),
        flagged: saved.filter((r) => r.ok && r.flagged).length,
        refused: results.length - saved.length,
      },
    });
    revalidatePath(`/supplier/${token}`);
    revalidatePath("/admin/inventory");
  }
  return { ok: true, results };
}
