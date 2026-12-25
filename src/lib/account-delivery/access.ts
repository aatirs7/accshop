import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { and, asc, count, desc, eq, gt, gte, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountAccessCodes, accountAccessSessions, accountDeliveries, accountDeliveryLinks, accountDeliveryUnits, accountSlots, auditLogs, deliverables, orders, products, stockAccounts } from "@/lib/db/schema";
import { decryptCredential } from "@/lib/crypto/credentials";
import type { SendOutcome } from "@/lib/email/resend";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { readStockField } from "@/lib/inventory/intake";
import { signInSteps, stockFieldsFor } from "@/lib/inventory/shared";
import { hashToken } from "@/lib/portal/sessions";
import { CODES_PER_HOUR, CODE_MS, CODE_TRIES, OPENS_PER_HOUR, SESSION_MS } from "./config";
import { codeEmail } from "./mail";
import { datesFor, settle, type Tx } from "./send";

/**
 * The buyer's side. The link says which delivery, and a code sent to the
 * order's own email says it is the buyer. The link alone opens nothing and
 * says nothing, not even an order code. The details are read from the stock
 * account at the moment they are asked for, one account at a time.
 */

export type AccessState = "invalid" | "ended" | "expired" | "code" | "open";
export type AccessUnit = { id: string; label: string; warranty: string; state: "ready" | "replaced" | "unavailable" };
export type AccessView = { state: Exclude<AccessState, "open"> } | { state: "open"; orderCode: string; product: string; units: AccessUnit[]; until: string };
export type CodeMailer = (mail: { to: string; once: string } & ReturnType<typeof codeEmail>) => Promise<SendOutcome>;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const isToken = (t: unknown): t is string => typeof t === "string" && TOKEN.test(t);
const hashCode = (linkId: string, code: string) => createHmac("sha256", env.AUTH_SECRET).update(`account-access-code:${linkId}:${code}`).digest("hex");

async function linkFor(db: Database | Tx, token: unknown, now: Date) {
  if (!isToken(token)) return { state: "invalid" as const };
  const [row] = await db
    .select({
      link: { id: accountDeliveryLinks.id, sendState: accountDeliveryLinks.sendState, revokedAt: accountDeliveryLinks.revokedAt, expiresAt: accountDeliveryLinks.expiresAt },
      delivery: accountDeliveries,
      order: { orderCode: orders.orderCode, paymentStatus: orders.paymentStatus, createdAt: orders.createdAt, deliveredAt: orders.deliveredAt },
      product: products.name,
    })
    .from(accountDeliveryLinks)
    .innerJoin(accountDeliveries, eq(accountDeliveries.id, accountDeliveryLinks.deliveryId))
    .innerJoin(orders, eq(orders.id, accountDeliveries.orderId))
    .innerJoin(products, eq(products.id, orders.productId))
    .where(eq(accountDeliveryLinks.tokenHash, hashToken(token)));
  if (!row) return { state: "invalid" as const };
  if (row.link.revokedAt || row.link.sendState === "failed" || row.order.paymentStatus !== "paid") return { state: "ended" as const };
  if (row.link.expiresAt.getTime() <= now.getTime()) return { state: "expired" as const };
  return { state: "live" as const, ...row };
}

async function hasSession(db: Database | Tx, linkId: string, session: string | undefined, now: Date) {
  if (!isToken(session)) return null;
  const [s] = await db
    .select({ expiresAt: accountAccessSessions.expiresAt })
    .from(accountAccessSessions)
    .where(and(eq(accountAccessSessions.tokenHash, hashToken(session)), eq(accountAccessSessions.linkId, linkId), gt(accountAccessSessions.expiresAt, now)));
  return s ?? null;
}

/** What the page shows. Opening it changes nothing. Before the code it says only whether the link still works. */
export async function accessView(db: Database, token: unknown, session: string | undefined, now = new Date()): Promise<AccessView> {
  const l = await linkFor(db, token, now);
  if (l.state !== "live") return { state: l.state };
  const s = await hasSession(db, l.link.id, session, now);
  if (!s) return { state: "code" };
  const rows = await db
    .select({
      id: accountDeliveryUnits.id,
      position: accountDeliveryUnits.position,
      sentStock: accountDeliveryUnits.stockAccountId,
      stock: accountSlots.stockAccountId,
      status: deliverables.status,
      deliveredAt: deliverables.deliveredAt,
      replacesId: deliverables.replacesDeliverableId,
      originalDeliveredAt: sql<Date | null>`(select o.delivered_at from ${deliverables} o where o.id = ${deliverables.replacesDeliverableId})`.mapWith(deliverables.deliveredAt),
    })
    .from(accountDeliveryUnits)
    .innerJoin(deliverables, eq(deliverables.id, accountDeliveryUnits.deliverableId))
    .leftJoin(accountSlots, eq(accountSlots.deliverableId, deliverables.id))
    .where(eq(accountDeliveryUnits.deliveryId, l.delivery.id))
    .orderBy(asc(accountDeliveryUnits.position));
  return {
    state: "open",
    orderCode: l.order.orderCode,
    product: l.product,
    until: s.expiresAt.toISOString(),
    units: rows.map((u) => {
      const w = datesFor(u, l.order, l.delivery.handoverAt);
      return {
        id: u.id,
        label: rows.length === 1 ? "Your account" : `Account ${u.position}`,
        warranty: w.startsAt && w.endsAt ? `Warranty: ${formatDate(w.startsAt)} to ${formatDate(w.endsAt)}${w.fromOriginal ? ", kept from the original account" : ""}` : "14-day replacement warranty",
        state: u.status === "replaced" ? "replaced" : u.stock !== u.sentStock ? "unavailable" : "ready",
      };
    }),
  };
}

export type CodeRequest = { ok: true } | { ok: false; reason: "invalid" | "ended" | "expired" | "limit" | "mail" };

/** Sends a code to the email the delivery went to, and nowhere else. The newest code replaces any earlier one. */
export async function requestCode(db: Database, send: CodeMailer, token: unknown, now = new Date()): Promise<CodeRequest> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const r = await db.transaction(async (tx) => {
    const l = await linkFor(tx, token, now);
    if (l.state !== "live") return { ok: false as const, reason: l.state };
    // One at a time per link, so many requests at once can't pass the limit together.
    await tx.select({ id: accountDeliveryLinks.id }).from(accountDeliveryLinks).where(eq(accountDeliveryLinks.id, l.link.id)).for("update");
    const [{ n }] = await tx.select({ n: count() }).from(accountAccessCodes).where(and(eq(accountAccessCodes.linkId, l.link.id), gte(accountAccessCodes.createdAt, new Date(now.getTime() - 60 * 60_000))));
    if (Number(n) >= CODES_PER_HOUR) return { ok: false as const, reason: "limit" as const };
    await tx.update(accountAccessCodes).set({ consumedAt: now }).where(and(eq(accountAccessCodes.linkId, l.link.id), isNull(accountAccessCodes.consumedAt)));
    const [c] = await tx.insert(accountAccessCodes).values({ linkId: l.link.id, codeHash: hashCode(l.link.id, code), expiresAt: new Date(now.getTime() + CODE_MS), createdAt: now }).returning({ id: accountAccessCodes.id });
    return { ok: true as const, codeId: c.id, to: l.delivery.recipientEmail };
  });
  if (!r.ok) return r;
  const sent = await send({ to: r.to, once: `account-code/${r.codeId}`, ...codeEmail(code) });
  return sent.state === "refused" ? { ok: false, reason: "mail" } : { ok: true };
}

export type CodeResult = { ok: true; session: string; expiresAt: Date } | { ok: false; reason: "invalid" | "ended" | "expired" | "wrong" };

/** The right code opens this one link for a short while. It also proves the email arrived, so an unclear delivery is settled here. */
export async function verifyCode(db: Database, token: unknown, rawCode: unknown, now = new Date()): Promise<CodeResult> {
  const l = await linkFor(db, token, now);
  if (l.state !== "live") return { ok: false, reason: l.state };
  const code = typeof rawCode === "string" ? rawCode.replace(/\D/g, "") : "";
  if (code.length !== 6) return { ok: false, reason: "wrong" };
  // The try is counted in the statement that checks the limit, so guesses at the same moment can't pass it.
  const [tried] = await db
    .update(accountAccessCodes)
    .set({ attempts: sql`${accountAccessCodes.attempts} + 1` })
    .where(
      and(
        isNull(accountAccessCodes.consumedAt),
        gt(accountAccessCodes.expiresAt, now),
        lt(accountAccessCodes.attempts, CODE_TRIES),
        eq(accountAccessCodes.id, db.select({ id: accountAccessCodes.id }).from(accountAccessCodes).where(eq(accountAccessCodes.linkId, l.link.id)).orderBy(desc(accountAccessCodes.createdAt), desc(accountAccessCodes.id)).limit(1)),
      ),
    )
    .returning({ id: accountAccessCodes.id, codeHash: accountAccessCodes.codeHash });
  if (!tried || !timingSafeEqual(Buffer.from(tried.codeHash, "hex"), Buffer.from(hashCode(l.link.id, code), "hex"))) return { ok: false, reason: "wrong" };
  return db.transaction(async (tx) => {
    const [used] = await tx.update(accountAccessCodes).set({ consumedAt: now }).where(and(eq(accountAccessCodes.id, tried.id), isNull(accountAccessCodes.consumedAt))).returning({ id: accountAccessCodes.id });
    if (!used) return { ok: false as const, reason: "wrong" as const };
    await settle(tx, l.link.id, { state: "sent", id: null }, now);
    const again = await linkFor(tx, token, now);
    if (again.state !== "live") return { ok: false as const, reason: again.state };
    const session = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + SESSION_MS);
    await tx.insert(accountAccessSessions).values({ linkId: l.link.id, tokenHash: hashToken(session), expiresAt, createdAt: now });
    await tx.insert(auditLogs).values({ action: "account_delivery.buyer_verified", entityType: "account_delivery", entityId: l.delivery.id });
    return { ok: true as const, session, expiresAt };
  });
}

export type OpenedUnit = { fields: { field: string; label: string; value: string }[]; steps: string[] };
export type OpenUnitResult = ({ ok: true } & OpenedUnit) | { ok: false; reason: "invalid" | "ended" | "expired" | "code" | "replaced" | "unavailable" | "limit" };

/**
 * One account's details for the verified buyer. Everything is checked again
 * with the account held still, and the opening is on record before a value
 * leaves: if that can't be saved, nothing is shown.
 */
export async function openUnit(db: Database, token: unknown, session: string | undefined, unitId: unknown, now = new Date()): Promise<OpenUnitResult> {
  const no = (reason: Extract<OpenUnitResult, { ok: false }>["reason"]) => ({ ok: false as const, reason });
  if (typeof unitId !== "string" || !unitId || unitId.length > 64) return no("unavailable");
  return db.transaction(async (tx) => {
    const first = await linkFor(tx, token, now);
    if (first.state !== "live") return no(first.state);
    if (!(await hasSession(tx, first.link.id, session, now))) return no("code");
    // The delivery held first: a new link, an ended link or a second opening is either seen here or waits.
    await tx.select({ id: accountDeliveries.id }).from(accountDeliveries).where(eq(accountDeliveries.id, first.delivery.id)).for("update");
    const [unit] = await tx.select().from(accountDeliveryUnits).where(and(eq(accountDeliveryUnits.id, unitId), eq(accountDeliveryUnits.deliveryId, first.delivery.id), eq(accountDeliveryUnits.active, true)));
    if (!unit) return no("unavailable");
    const [d] = await tx.select({ status: deliverables.status, deliveredAt: deliverables.deliveredAt }).from(deliverables).where(eq(deliverables.id, unit.deliverableId)).for("share");
    const l = await linkFor(tx, token, now);
    if (l.state !== "live") return no(l.state);
    if (d?.status === "replaced") return no("replaced");
    if (d?.status !== "delivered" || !d.deliveredAt || l.delivery.state !== "sent") return no("unavailable");
    const [stock] = await tx
      .select({ id: stockAccounts.id, ciphertext: stockAccounts.ciphertext, iv: stockAccounts.iv, authTag: stockAccounts.authTag, keyVersion: stockAccounts.keyVersion, reviewStatus: stockAccounts.reviewStatus, contactKind: stockAccounts.contactKind, codeMethod: stockAccounts.codeMethod })
      .from(accountSlots)
      .innerJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
      .where(and(eq(accountSlots.deliverableId, unit.deliverableId), eq(stockAccounts.id, unit.stockAccountId)));
    if (!stock) return no("unavailable");
    const [{ n }] = await tx.select({ n: count() }).from(auditLogs).where(and(eq(auditLogs.entityType, "account_delivery"), eq(auditLogs.entityId, l.delivery.id), eq(auditLogs.action, "account_delivery.details_opened"), gte(auditLogs.createdAt, new Date(now.getTime() - 60 * 60_000))));
    if (Number(n) >= OPENS_PER_HOUR) return no("limit");

    const fields: OpenedUnit["fields"] = [];
    try {
      const payload = decryptCredential(stock, stock.id);
      for (const f of stockFieldsFor(stock)) {
        const value = readStockField(payload, f.field);
        if (value != null) fields.push({ field: f.field, label: f.label, value });
      }
    } catch {
      return no("unavailable");
    }
    if (!fields.length) return no("unavailable");
    await tx.insert(auditLogs).values({ action: "account_delivery.details_opened", entityType: "account_delivery", entityId: l.delivery.id, metadata: { account: unit.position, fields: fields.map((f) => f.field).join(",") }, createdAt: now });
    if (!l.delivery.firstOpenedAt) await tx.update(accountDeliveries).set({ firstOpenedAt: now }).where(eq(accountDeliveries.id, l.delivery.id));
    return { ok: true as const, fields, steps: signInSteps(stock.contactKind ?? (stock.reviewStatus === "legacy_unverified" ? "email" : null), stock.codeMethod) };
  });
}
