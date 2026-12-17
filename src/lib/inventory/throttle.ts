import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { and, count, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";

/**
 * Attempt limiting for the public supplier link. Attempts are counted from
 * audit_logs rows keyed by a hash of the caller's IP, so no new table and no
 * raw IP in the key.
 */

const WINDOW_MS = 15 * 60 * 1000;
export const BAD_TOKEN_LIMIT = 10;
export const SUBMIT_LIMIT = 30;

export async function callerKey(): Promise<string> {
  let ip = "unknown";
  try {
    const h = await headers();
    ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
  } catch {
    // outside a request
  }
  return createHash("sha256").update(`supplier-portal:${ip}`).digest("hex").slice(0, 32);
}

export async function recentAttempts(key: string, action: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityType, "supplier_portal"),
        eq(auditLogs.entityId, key),
        eq(auditLogs.action, action),
        gt(auditLogs.createdAt, new Date(Date.now() - WINDOW_MS)),
      ),
    );
  return Number(n);
}

export async function recordAttempt(key: string, action: string): Promise<void> {
  try {
    await db.insert(auditLogs).values({ action, entityType: "supplier_portal", entityId: key });
  } catch (err) {
    console.error("supplier attempt log failed", action, err instanceof Error ? err.message : "");
  }
}

/** True when this caller has tried too many wrong links recently. */
export async function isLockedOut(key: string): Promise<boolean> {
  return (await recentAttempts(key, "supplier_portal.bad_token")) >= BAD_TOKEN_LIMIT;
}
