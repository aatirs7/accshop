"use server";

import { revalidatePath } from "next/cache";
import { and, count, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditLogs, stockAccounts } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { decryptCredential } from "@/lib/crypto/credentials";
import { SECRET_FIELDS, readStockField } from "@/lib/inventory/intake";
import {
  REVIEW_CHECKS,
  approveStock,
  rejectStock,
  setReviewCheck,
  type ReviewCheck,
} from "@/lib/inventory/store";
import type { ActionResult } from "@/actions/admin/orders";
import { syncStatusForStock } from "@/lib/purchasing/store";

const REVEALS_PER_HOUR = 200;

function refresh(id: string) {
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/purchasing", "layout");
  revalidatePath(`/admin/inventory/${id}`);
}

export async function setStockCheck(id: string, check: string, value: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!(check in REVIEW_CHECKS)) return { ok: false, error: "Unknown check." };
  const ok = await setReviewCheck(db, id, check as ReviewCheck, value);
  if (!ok) return { ok: false, error: "This account is no longer under review." };
  await audit({
    actorUserId: admin.id,
    action: "stock_account.check_set",
    entityType: "stock_account",
    entityId: id,
    metadata: { check, value },
  });
  refresh(id);
  return { ok: true };
}

export async function approveStockAccount(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const ok = await approveStock(db, id, admin.id);
  if (!ok) return { ok: false, error: "Tick all four checks first. Only accounts under review can be approved." };
  await audit({ actorUserId: admin.id, action: "stock_account.approved", entityType: "stock_account", entityId: id });
  await syncStatusForStock(db, id, admin.id);
  refresh(id);
  return { ok: true };
}

export async function rejectStockAccount(id: string, reason: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = z.string().trim().min(3).max(500).safeParse(reason);
  if (!r.success) return { ok: false, error: "Write a short reason (3 to 500 characters)." };
  const ok = await rejectStock(db, id, admin.id, r.data);
  if (!ok) return { ok: false, error: "This account can't be rejected now." };
  // The reason is stored on the row only, not copied into the audit log.
  await audit({ actorUserId: admin.id, action: "stock_account.rejected", entityType: "stock_account", entityId: id });
  await syncStatusForStock(db, id, admin.id);
  refresh(id);
  return { ok: true };
}

export type RevealResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * Returns one stock-account secret to an admin. Every call writes an audit
 * row with who, when, which account, which field and reveal-or-copy; never
 * the value.
 */
export async function revealStockSecret(id: string, field: string, mode: "reveal" | "copy"): Promise<RevealResult> {
  const admin = await requireAdmin();
  const f = SECRET_FIELDS.find((x) => x === field);
  if (!f || (mode !== "reveal" && mode !== "copy")) return { ok: false, error: "Unknown field." };

  const [{ n }] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.actorUserId, admin.id),
        eq(auditLogs.entityType, "stock_account"),
        eq(auditLogs.action, "stock_account.secret_accessed"),
        gt(auditLogs.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
      ),
    );
  if (Number(n) >= REVEALS_PER_HOUR) return { ok: false, error: "Too many reveals in the last hour." };

  const row = await db.query.stockAccounts.findFirst({
    where: eq(stockAccounts.id, id),
    columns: { id: true, ciphertext: true, iv: true, authTag: true, keyVersion: true },
  });
  if (!row) return { ok: false, error: "Not found." };

  let value: string | null = null;
  try {
    value = readStockField(decryptCredential(row, row.id), f);
  } catch {
    return { ok: false, error: "This account can't be decrypted." };
  }
  await audit({
    actorUserId: admin.id,
    action: "stock_account.secret_accessed",
    entityType: "stock_account",
    entityId: id,
    metadata: { field: f, mode, found: value != null },
  });
  if (value == null) return { ok: false, error: "Not on file for this account." };
  return { ok: true, value };
}
