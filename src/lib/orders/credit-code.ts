import { and, eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { affiliates, partners } from "@/lib/db/schema";

/** Whether a typed referral code belongs to anyone active, whoever is buying. */
export async function isReferralCode(db: Database, code: string): Promise<boolean> {
  if (!code) return false;
  const [a, p] = await Promise.all([
    db.query.affiliates.findFirst({ where: and(eq(affiliates.code, code), eq(affiliates.status, "active")), columns: { id: true } }),
    db.query.partners.findFirst({ where: and(eq(partners.referralCode, code), eq(partners.status, "approved")), columns: { id: true } }),
  ]);
  return Boolean(a || p);
}
