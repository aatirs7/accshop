import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { ulid } from "ulid";
import type { Database } from "@/lib/db";
import { stockAccounts } from "@/lib/db/schema";
import {
  credentialFingerprint,
  decryptCredential,
  encryptCredential,
} from "@/lib/crypto/credentials";
import {
  buildStockPayload,
  classifyDuplicates,
  contactHash,
  readStockField,
  usernameHash,
  validateIntakeRow,
  type ExistingIdentity,
  type ValidIntakeRow,
} from "@/lib/inventory/intake";

/** Only approved, unassigned accounts count as available stock. */
export const availableStock = and(
  eq(stockAccounts.reviewStatus, "approved"),
  eq(stockAccounts.used, false),
);

export type IntakeRowResult =
  | { ok: true; id: string; flagged: boolean }
  | { ok: false; errors: string[] };

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/**
 * Identities already on file that could match this batch. New rows carry
 * hashes; legacy rows (loaded before review existed) are decrypted in memory
 * to compute theirs. Values never leave this function.
 */
async function existingIdentities(
  db: Database,
  uHashes: string[],
  cHashes: string[],
): Promise<ExistingIdentity[]> {
  const out: ExistingIdentity[] = [];
  if (uHashes.length || cHashes.length) {
    const hashed = await db
      .select({ id: stockAccounts.id, u: stockAccounts.usernameHash, c: stockAccounts.contactHash })
      .from(stockAccounts)
      .where(
        or(
          uHashes.length ? inArray(stockAccounts.usernameHash, uHashes) : undefined,
          cHashes.length ? inArray(stockAccounts.contactHash, cHashes) : undefined,
        ),
      );
    for (const h of hashed) out.push({ id: h.id, usernameHash: h.u ?? "", contactHash: h.c ?? "" });
  }
  const legacy = await db
    .select({
      id: stockAccounts.id,
      ciphertext: stockAccounts.ciphertext,
      iv: stockAccounts.iv,
      authTag: stockAccounts.authTag,
      keyVersion: stockAccounts.keyVersion,
    })
    .from(stockAccounts)
    .where(isNull(stockAccounts.usernameHash))
    .limit(5000);
  for (const row of legacy) {
    try {
      const payload = decryptCredential(row, row.id);
      const u = readStockField(payload, "username");
      const c = readStockField(payload, "contact");
      out.push({ id: row.id, usernameHash: u ? usernameHash(u) : "", contactHash: c ? contactHash(c) : "" });
    } catch {
      // Unreadable legacy row: nothing to compare against.
    }
  }
  return out.filter((e) => e.usernameHash || e.contactHash);
}

/**
 * Validates and saves a supplier batch. Valid, non-duplicate rows are saved
 * as Pending verification; partial matches are saved flagged; invalid rows
 * and exact duplicates are refused with their reasons. Results line up with
 * the input rows.
 */
export async function saveIntakeBatch(
  db: Database,
  input: { supplierId: string; productId: string; rows: unknown[] },
): Promise<IntakeRowResult[]> {
  const results: IntakeRowResult[] = input.rows.map(() => ({ ok: false, errors: [] }));
  const valid: { index: number; row: ValidIntakeRow; u: string; c: string }[] = [];
  input.rows.forEach((raw, index) => {
    const v = validateIntakeRow(raw);
    if (!v.ok) results[index] = { ok: false, errors: v.errors };
    else valid.push({ index, row: v.row, u: usernameHash(v.row.username), c: contactHash(v.row.contact) });
  });
  if (!valid.length) return results;

  const existing = await existingIdentities(
    db,
    valid.map((v) => v.u),
    valid.map((v) => v.c),
  );
  const verdicts = classifyDuplicates(
    valid.map((v) => ({ usernameHash: v.u, contactHash: v.c })),
    existing,
  );

  const batchId = ulid();
  for (let i = 0; i < valid.length; i++) {
    const { index, row, u, c } = valid[i];
    const verdict = verdicts[i];
    if (verdict.kind === "block") {
      results[index] = { ok: false, errors: [verdict.reason] };
      continue;
    }
    const id = ulid();
    const payload = buildStockPayload(row);
    const enc = encryptCredential(payload, id);
    try {
      await db.insert(stockAccounts).values({
        id,
        supplierId: input.supplierId,
        productId: input.productId,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        keyVersion: enc.keyVersion,
        fingerprint: credentialFingerprint(payload),
        reviewStatus: "pending",
        contactKind: row.contactKind,
        codeMethod: row.codeMethod,
        usernameHash: u,
        contactHash: c,
        batchId,
        flagged: verdict.kind === "flag",
        flagReason: verdict.kind === "flag" ? verdict.reason : null,
        mailboxConfirmed: true,
      });
      results[index] = { ok: true, id, flagged: verdict.kind === "flag" };
    } catch (err) {
      if (isUniqueViolation(err)) {
        results[index] = { ok: false, errors: ["This account was already submitted."] };
      } else {
        throw err;
      }
    }
  }
  return results;
}

export type SupplierStatus = "Pending verification" | "Approved" | "Not approved" | "Delivered";

export function supplierStatusLabel(row: { reviewStatus: string; used: boolean }): SupplierStatus {
  if (row.used) return "Delivered";
  if (row.reviewStatus === "approved") return "Approved";
  if (row.reviewStatus === "rejected") return "Not approved";
  return "Pending verification";
}

/**
 * A supplier's own submissions, newest first. Explicit columns: never the
 * encrypted values, hashes, flags or internal rejection notes.
 */
export async function listSupplierSubmissions(db: Database, supplierId: string, limit = 100) {
  const rows = await db
    .select({
      id: stockAccounts.id,
      productId: stockAccounts.productId,
      hint: stockAccounts.fingerprint,
      reviewStatus: stockAccounts.reviewStatus,
      used: stockAccounts.used,
      createdAt: stockAccounts.createdAt,
    })
    .from(stockAccounts)
    .where(eq(stockAccounts.supplierId, supplierId))
    .orderBy(desc(stockAccounts.createdAt))
    .limit(limit);
  return rows.map(({ reviewStatus, used, ...r }) => ({
    ...r,
    status: supplierStatusLabel({ reviewStatus, used }),
  }));
}

// ---------------------------------------------------------------------------
// Admin review
// ---------------------------------------------------------------------------

export const REVIEW_CHECKS = {
  accessVerified: "checkAccessVerified",
  shopEligible: "checkShopEligible",
  inboxPrivacy: "checkInboxPrivacy",
  device: "checkDevice",
} as const;
export type ReviewCheck = keyof typeof REVIEW_CHECKS;

const reviewable = and(
  inArray(stockAccounts.reviewStatus, ["pending", "legacy_unverified"]),
  eq(stockAccounts.used, false),
);

/** Ticks or unticks one checklist item while the row is still under review. */
export async function setReviewCheck(db: Database, id: string, check: ReviewCheck, value: boolean) {
  const updated = await db
    .update(stockAccounts)
    .set({ [REVIEW_CHECKS[check]]: value })
    .where(and(eq(stockAccounts.id, id), reviewable))
    .returning({ id: stockAccounts.id });
  return updated.length === 1;
}

/** Approves only when every check is ticked and the row is still under review. */
export async function approveStock(db: Database, id: string, reviewerId: string) {
  const updated = await db
    .update(stockAccounts)
    .set({ reviewStatus: "approved", reviewedByUserId: reviewerId, reviewedAt: new Date(), rejectionReason: null })
    .where(
      and(
        eq(stockAccounts.id, id),
        reviewable,
        eq(stockAccounts.checkAccessVerified, true),
        eq(stockAccounts.checkShopEligible, true),
        eq(stockAccounts.checkInboxPrivacy, true),
        eq(stockAccounts.checkDevice, true),
      ),
    )
    .returning({ id: stockAccounts.id });
  return updated.length === 1;
}

/** Rejects a row under review, or pulls an approved one that isn't assigned. */
export async function rejectStock(db: Pick<Database, "update">, id: string, reviewerId: string, reason: string) {
  const updated = await db
    .update(stockAccounts)
    .set({ reviewStatus: "rejected", reviewedByUserId: reviewerId, reviewedAt: new Date(), rejectionReason: reason })
    .where(
      and(
        eq(stockAccounts.id, id),
        eq(stockAccounts.used, false),
        sql`${stockAccounts.reviewStatus} <> 'rejected'`,
      ),
    )
    .returning({ id: stockAccounts.id });
  return updated.length === 1;
}
