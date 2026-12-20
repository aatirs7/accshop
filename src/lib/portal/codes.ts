import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, gt, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerMembers, partners, portalSignInCodes } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { portalAudit } from "./audit";
import {
  PORTAL_CODE_MAX_ATTEMPTS,
  PORTAL_CODE_TTL_MS,
  PORTAL_CODES_PER_HOUR,
  emailCodesAvailable,
} from "./config";
import { normalizeEmail } from "./members";
import { createPortalSession } from "./sessions";

/**
 * Passwordless sign-in with a 6 digit code sent to the member's own email.
 *
 * - Only an active member of an approved partner whose portal is open gets a
 *   code. Anyone else gets the same answer and nothing is stored or sent, so
 *   the form never reveals who is a member.
 * - Only an HMAC of the code (keyed with AUTH_SECRET and bound to the member)
 *   is stored. A code works once, for 10 minutes, with at most 5 tries. A new
 *   code replaces the previous one. At most 5 codes per member per hour.
 * - The code is only ever sent by email. It is never put in a URL.
 */

export type SendCode = (to: string, code: string) => Promise<void>;

const GENERIC_SENT = "If that email belongs to an approved member, a sign-in code is on its way. It works for 10 minutes.";
const GENERIC_FAIL = "That code did not work. Check it, or ask for a new one.";

const hashCode = (memberId: string, code: string) =>
  createHmac("sha256", env.AUTH_SECRET).update(`portal-code:${memberId}:${code}`).digest("hex");

async function eligibleMember(db: Database, email: string) {
  const [m] = await db
    .select({ id: partnerMembers.id, partnerId: partnerMembers.partnerId, email: partnerMembers.email })
    .from(partnerMembers)
    .innerJoin(partners, eq(partners.id, partnerMembers.partnerId))
    .where(
      and(
        eq(partnerMembers.email, email),
        eq(partnerMembers.status, "active"),
        eq(partners.status, "approved"),
        isNotNull(partners.portalEnabledAt),
      ),
    );
  return m ?? null;
}

export type RequestResult = { ok: true; message: string } | { ok: false; error: string };

export async function requestSignInCode(
  db: Database,
  rawEmail: unknown,
  deps: { send: SendCode; now?: Date },
): Promise<RequestResult> {
  if (!emailCodesAvailable()) return { ok: false, error: "Email sign-in is not available yet." };
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, error: "Enter your email address." };
  const now = deps.now ?? new Date();

  const member = await eligibleMember(db, email);
  if (!member) return { ok: true, message: GENERIC_SENT };

  const [{ n }] = await db
    .select({ n: count() })
    .from(portalSignInCodes)
    .where(and(eq(portalSignInCodes.memberId, member.id), gte(portalSignInCodes.createdAt, new Date(now.getTime() - 60 * 60 * 1000))));
  if (Number(n) >= PORTAL_CODES_PER_HOUR) {
    await portalAudit(db, {
      partnerId: member.partnerId,
      actor: { kind: "system" },
      action: "signin.code_throttled",
      entityType: "partner_member",
      entityId: member.id,
    });
    return { ok: true, message: GENERIC_SENT };
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.transaction(async (tx) => {
    // The newest code replaces any earlier one still open.
    await tx
      .update(portalSignInCodes)
      .set({ consumedAt: now })
      .where(and(eq(portalSignInCodes.memberId, member.id), isNull(portalSignInCodes.consumedAt)));
    await tx.insert(portalSignInCodes).values({
      memberId: member.id,
      codeHash: hashCode(member.id, code),
      expiresAt: new Date(now.getTime() + PORTAL_CODE_TTL_MS),
      createdAt: now,
    });
    await portalAudit(tx, {
      partnerId: member.partnerId,
      actor: { kind: "system" },
      action: "signin.code_sent",
      entityType: "partner_member",
      entityId: member.id,
    });
  });
  await deps.send(member.email, code);
  return { ok: true, message: GENERIC_SENT };
}

export type VerifyResult =
  | { ok: true; token: string; expiresAt: Date; trusted: boolean }
  | { ok: false; error: string };

export async function verifySignInCode(
  db: Database,
  input: { email: unknown; code: unknown; trusted: boolean; deviceLabel: string; now?: Date },
): Promise<VerifyResult> {
  if (!emailCodesAvailable()) return { ok: false, error: "Email sign-in is not available yet." };
  const email = normalizeEmail(input.email);
  const code = typeof input.code === "string" ? input.code.replace(/\s+/g, "") : "";
  if (!email || !/^\d{6}$/.test(code)) return { ok: false, error: GENERIC_FAIL };
  const now = input.now ?? new Date();

  const member = await eligibleMember(db, email);
  if (!member) return { ok: false, error: GENERIC_FAIL };

  // Use up one try on the newest open code. The try is counted in the same
  // statement that checks the limit, so racing guesses cannot exceed it.
  const [open] = await db
    .update(portalSignInCodes)
    .set({ attempts: sql`${portalSignInCodes.attempts} + 1` })
    .where(
      and(
        eq(portalSignInCodes.memberId, member.id),
        isNull(portalSignInCodes.consumedAt),
        gt(portalSignInCodes.expiresAt, now),
        lt(portalSignInCodes.attempts, PORTAL_CODE_MAX_ATTEMPTS),
        eq(
          portalSignInCodes.id,
          db
            .select({ id: portalSignInCodes.id })
            .from(portalSignInCodes)
            .where(and(eq(portalSignInCodes.memberId, member.id), isNull(portalSignInCodes.consumedAt)))
            .orderBy(desc(portalSignInCodes.createdAt), desc(portalSignInCodes.id))
            .limit(1),
        ),
      ),
    )
    .returning({ id: portalSignInCodes.id, codeHash: portalSignInCodes.codeHash });
  if (!open) return { ok: false, error: GENERIC_FAIL };

  const expected = Buffer.from(open.codeHash, "hex");
  const actual = Buffer.from(hashCode(member.id, code), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    await portalAudit(db, {
      partnerId: member.partnerId,
      actor: { kind: "system" },
      action: "signin.code_wrong",
      entityType: "partner_member",
      entityId: member.id,
    });
    return { ok: false, error: GENERIC_FAIL };
  }

  return db.transaction(async (tx) => {
    // Single use: only one request can consume the code.
    const [used] = await tx
      .update(portalSignInCodes)
      .set({ consumedAt: now })
      .where(and(eq(portalSignInCodes.id, open.id), isNull(portalSignInCodes.consumedAt)))
      .returning({ id: portalSignInCodes.id });
    if (!used) return { ok: false as const, error: GENERIC_FAIL };
    const s = await createPortalSession(tx, {
      memberId: member.id,
      partnerId: member.partnerId,
      trusted: input.trusted,
      deviceLabel: input.deviceLabel,
      method: "email_code",
      now,
    });
    return { ok: true as const, token: s.token, expiresAt: s.expiresAt, trusted: input.trusted };
  });
}
