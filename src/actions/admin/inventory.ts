"use server";

import { revalidatePath } from "next/cache";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditLogs, stockAccounts } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { decryptCredential } from "@/lib/crypto/credentials";
import { SECRET_FIELDS, copyAllText, readStockField, stockFieldsFor, type SecretField } from "@/lib/inventory/intake";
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

/** Secrets this admin opened in the last hour. A Copy all counts once per field it returned. */
async function overRevealLimit(adminId: string, adding: number): Promise<boolean> {
  const [{ n }] = await db
    .select({ n: sql<number>`coalesce(sum(coalesce((${auditLogs.metadata}->>'count')::int, 1)), 0)` })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.actorUserId, adminId),
        eq(auditLogs.entityType, "stock_account"),
        eq(auditLogs.action, "stock_account.secret_accessed"),
        gt(auditLogs.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
      ),
    );
  return Number(n) + adding > REVEALS_PER_HOUR;
}

/**
 * Every sign-in detail of the ONE stock account the admin has open, as
 * labelled lines ready to paste. Same admin check, hourly limit and audit
 * action as a single reveal; the audit row holds the field names, never a
 * value. There is no form of this that takes more than one account.
 */
export async function copyAllStockSecrets(id: string): Promise<RevealResult> {
  const admin = await requireAdmin();
  if (typeof id !== "string" || !id) return { ok: false, error: "Not found." };
  const row = await db.query.stockAccounts.findFirst({
    where: eq(stockAccounts.id, id),
    columns: { id: true, ciphertext: true, iv: true, authTag: true, keyVersion: true, reviewStatus: true, contactKind: true, codeMethod: true },
  });
  if (!row) return { ok: false, error: "Not found." };
  const fields = stockFieldsFor(row);
  if (await overRevealLimit(admin.id, fields.length)) return { ok: false, error: "Too many reveals in the last hour." };

  const rows: { label: string; value: string }[] = [];
  const found: SecretField[] = [];
  try {
    const payload = decryptCredential(row, row.id);
    for (const f of fields) {
      const value = readStockField(payload, f.field);
      if (value == null) continue;
      found.push(f.field);
      rows.push({ label: f.copyLabel, value });
    }
  } catch {
    return { ok: false, error: "This account can't be decrypted." };
  }
  await audit({
    actorUserId: admin.id,
    action: "stock_account.secret_accessed",
    entityType: "stock_account",
    entityId: id,
    metadata: { field: "all", fields: found.join(","), count: found.length, mode: "copy_all", found: found.length > 0 },
  });
  if (!rows.length) return { ok: false, error: "Nothing on file for this account." };
  return { ok: true, value: copyAllText(rows) };
}

/**
 * Returns one stock-account secret to an admin. Every call writes an audit
 * row with who, when, which account, which field and reveal-or-copy; never
 * the value.
 */
export async function revealStockSecret(id: string, field: string, mode: "reveal" | "copy"): Promise<RevealResult> {
  const admin = await requireAdmin();
  const f = SECRET_FIELDS.find((x) => x === field);
  if (!f || (mode !== "reveal" && mode !== "copy")) return { ok: false, error: "Unknown field." };

  if (await overRevealLimit(admin.id, 1)) return { ok: false, error: "Too many reveals in the last hour." };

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
