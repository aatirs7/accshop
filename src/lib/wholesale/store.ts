import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountSlots,
  auditLogs,
  bulkPaymentAttempts,
  bulkPaymentEvents,
  bulkPaymentLinks,
  bulkSales,
  partners,
  products,
} from "@/lib/db/schema";
import { unassignInTx } from "@/lib/inventory/slots";
import { PARTNER_ORDER_SOURCE, insertSourceSafely } from "@/lib/sources/store";

/**
 * Wholesale payment links (phase 1).
 *
 * An admin makes a bulk order for an approved partner at a locked quantity
 * and unit price. The bulk order itself (`bulk_sales`) is the one record of
 * the sale: it starts unpaid, holds its account slots from the first minute,
 * and becomes paid exactly once, when the card processor confirms the exact
 * total in USD for a checkout we opened for it. Nothing here creates a site
 * order, a commission or a promo discount, and nothing here emails anyone.
 *
 * Every function takes the database and the card processor, so the rules run
 * on an in-memory database with a pretend processor in the tests.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type WholesaleStatus = "unpaid" | "paid" | "expired" | "cancelled" | "payment_review";
export type ReviewReason =
  | "amount_mismatch"
  | "currency_mismatch"
  | "currency_missing"
  | "paid_after_expiry"
  | "paid_after_cancel"
  | "duplicate_payment";
export type Processor = "STRIPE" | "PAYPAL";

/** The two card processor calls this feature makes. Both already exist for site checkout. */
export interface WholesaleProvider {
  createCheckout(input: { orderCode: string; totalCents: number; returnUrl: string; only?: Processor; attempt?: number }): Promise<{
    url: string;
    orderId: string;
    processor: Processor;
    idempotencyKey: string;
  }>;
  getStatus(orderId: string): Promise<{ status: string; amountMinorUnits: number; currency: string }>;
}

export type Deps = { provider: WholesaleProvider; appUrl: string; now?: () => Date };

export const CURRENCY = "USD";
export const MAX_QUANTITY = 500;
export const MIN_UNIT_PRICE_CENTS = 100;
export const MAX_UNIT_PRICE_CENTS = 10_000_000;
export const MAX_TOTAL_CENTS = 100_000_000;
/** 48 hours, like a link a partner makes in the portal. The owner can pick another length. */
export const DEFAULT_EXPIRY_DAYS = 2;
export const MAX_EXPIRY_DAYS = 30;
/** How long a closed order's open checkouts are still watched for a late payment. */
const WATCH_DAYS = 60;

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const WHOLESALE_CODE_PATTERN = /^WS-[0-9A-HJKMNP-TV-Z]{8}$/;

export function generateWholesaleCode(): string {
  const bytes = randomBytes(8);
  let code = "";
  for (let i = 0; i < 8; i++) code += ALPHABET[bytes[i] % 32];
  return `WS-${code}`;
}

export function payPath(token: string): string {
  return `/pay/w/${token}`;
}

/** What the buyer and the admin see: an unpaid link past its date reads as expired at once. */
export function effectiveStatus(status: string | null, expiresAt: Date, now: Date): WholesaleStatus {
  if (status === "unpaid" && now.getTime() > expiresAt.getTime()) return "expired";
  return (status ?? "unpaid") as WholesaleStatus;
}

export const STATUS_LABEL: Record<WholesaleStatus, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  expired: "Expired",
  cancelled: "Cancelled",
  payment_review: "Payment review",
};

export const REVIEW_TEXT: Record<ReviewReason, string> = {
  amount_mismatch: "A payment arrived for a different amount than this order's total. It was not counted.",
  currency_mismatch: "A payment arrived in a currency other than USD. It was not counted.",
  currency_missing: "A payment for the exact total arrived, but Blitz did not say which currency it was in. It was not counted.",
  paid_after_expiry: "A payment for the exact total arrived after the link expired. It was not counted.",
  paid_after_cancel: "A payment for the exact total arrived after the link was cancelled. It was not counted.",
  duplicate_payment: "A second payment arrived for this order. Only one payment is counted.",
};

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

async function event(
  tx: Tx,
  bulkSaleId: string,
  type: string,
  extra: { amountCents?: number | null; providerReference?: string | null; detail?: Record<string, unknown>; actorUserId?: string | null; at?: Date } = {},
) {
  await tx.insert(bulkPaymentEvents).values({
    bulkSaleId,
    type,
    amountCents: extra.amountCents ?? null,
    providerReference: extra.providerReference ?? null,
    detail: extra.detail ?? null,
    actorUserId: extra.actorUserId ?? null,
    ...(extra.at ? { createdAt: extra.at } : {}),
  });
}

/** Written in the same transaction as the change it records. Never holds the link, an email or a key. */
async function auditTx(tx: Tx, actorUserId: string | null, action: string, bulkSaleId: string, metadata: Record<string, unknown>) {
  await tx.insert(auditLogs).values({ actorUserId, action, entityType: "bulk_sale", entityId: bulkSaleId, metadata });
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateInput = {
  partnerId: string;
  productId: string;
  quantity: number;
  unitPriceCents: number;
  /** The total the admin saw on screen. The server works out its own and the two must agree. */
  expectedTotalCents: number;
  currency: string;
  buyerEmail?: string | null;
  expiresInDays?: number;
  actorUserId: string | null;
  requestKey?: string | null;
};

export type CreateResult =
  | { ok: true; bulkSaleId: string; orderCode: string; token: string; already?: boolean }
  | { ok: false; error: string };

async function priorByRequestKey(db: Database, key: string | null | undefined): Promise<CreateResult | null> {
  if (!key) return null;
  const [row] = await db
    .select({ bulkSaleId: bulkPaymentLinks.bulkSaleId, orderCode: bulkPaymentLinks.orderCode, token: bulkPaymentLinks.token })
    .from(bulkPaymentLinks)
    .where(eq(bulkPaymentLinks.requestKey, key));
  return row ? { ok: true, ...row, already: true } : null;
}

/**
 * Makes the pending bulk order, its account slots and its payment link in
 * one go. The checkout is opened at the processor first, so a link is only
 * ever handed out when it can really be paid.
 */
export async function createWholesaleOrder(db: Database, input: CreateInput, deps: Deps): Promise<CreateResult> {
  const now = deps.now?.() ?? new Date();
  const prior = await priorByRequestKey(db, input.requestKey);
  if (prior) return prior;

  const { quantity, unitPriceCents } = input;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    return { ok: false, error: `Enter a quantity between 1 and ${MAX_QUANTITY}.` };
  }
  if (!Number.isInteger(unitPriceCents) || unitPriceCents < MIN_UNIT_PRICE_CENTS || unitPriceCents > MAX_UNIT_PRICE_CENTS) {
    return { ok: false, error: "Enter the unit price in dollars, at least $1." };
  }
  if (input.currency !== CURRENCY) return { ok: false, error: "Payment links are in USD only." };
  const totalCents = quantity * unitPriceCents;
  if (totalCents > MAX_TOTAL_CENTS) return { ok: false, error: "That total is too large for one payment link." };
  if (input.expectedTotalCents !== totalCents) {
    return { ok: false, error: "The total does not match quantity times unit price. Check the numbers and try again." };
  }
  const days = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    return { ok: false, error: `Pick how long the link stays open, from 1 to ${MAX_EXPIRY_DAYS} days.` };
  }
  const buyerEmail = input.buyerEmail?.trim().toLowerCase() || null;
  if (buyerEmail && (buyerEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail))) {
    return { ok: false, error: "That buyer email doesn't look right. Leave it empty if you don't have it." };
  }

  const [partner] = await db
    .select({ id: partners.id, name: partners.businessName, status: partners.status })
    .from(partners)
    .where(eq(partners.id, input.partnerId));
  if (!partner) return { ok: false, error: "That partner no longer exists." };
  if (partner.status !== "approved") return { ok: false, error: "Payment links can only be made for an approved partner." };
  const [product] = await db
    .select({ id: products.id, name: products.name, active: products.active })
    .from(products)
    .where(eq(products.id, input.productId));
  if (!product || !product.active) return { ok: false, error: "That product is not available." };

  const orderCode = generateWholesaleCode();
  const token = randomBytes(32).toString("base64url");
  let checkout: Awaited<ReturnType<WholesaleProvider["createCheckout"]>>;
  try {
    checkout = await deps.provider.createCheckout({ orderCode, totalCents, returnUrl: `${deps.appUrl}${payPath(token)}/return` });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/not connected/i.test(msg)) {
      return { ok: false, error: "Blitz is not connected. Add the Blitz API key on Payments first. No link was made." };
    }
    console.error("[wholesale] checkout could not be opened:", msg);
    return { ok: false, error: "Blitz could not open a checkout for this order, so no link was made. Try again in a minute." };
  }
  if (!/^https:\/\//i.test(checkout.url)) return { ok: false, error: "Blitz returned a checkout address we can't use. No link was made." };

  try {
    const bulkSaleId = await db.transaction(async (tx) => {
      const [sale] = await tx
        .insert(bulkSales)
        .values({
          coachName: partner.name,
          accounts: quantity,
          revenueCents: totalCents,
          profitCents: 0,
          soldAt: now,
          notes: `Payment link ${orderCode}`,
          createdBy: input.actorUserId,
          paymentStatus: "unpaid",
          createdAt: now,
        })
        .returning({ id: bulkSales.id });
      await tx.insert(bulkPaymentLinks).values({
        bulkSaleId: sale.id,
        orderCode,
        token,
        requestKey: input.requestKey || null,
        partnerId: partner.id,
        productId: product.id,
        quantity,
        unitPriceCents,
        currency: CURRENCY,
        totalCents,
        buyerEmail,
        expiresAt: new Date(now.getTime() + days * 86_400_000),
        createdBy: input.actorUserId,
        createdAt: now,
      });
      await tx.insert(bulkPaymentAttempts).values({
        bulkSaleId: sale.id,
        blitzOrderId: checkout.orderId,
        processor: checkout.processor,
        idempotencyKey: checkout.idempotencyKey,
        checkoutUrl: checkout.url,
        createdAt: now,
      });
      await tx
        .insert(accountSlots)
        .values(Array.from({ length: quantity }, (_, i) => ({ kind: "bulk", bulkSaleId: sale.id, position: i + 1 })));
      const detail = { orderCode, partnerId: partner.id, productId: product.id, quantity, unitPriceCents, totalCents, currency: CURRENCY, expiresInDays: days };
      await insertSourceSafely(tx, { kind: "bulk", id: sale.id }, PARTNER_ORDER_SOURCE, input.actorUserId);
      await event(tx, sale.id, "link_created", { amountCents: totalCents, providerReference: checkout.orderId, detail, actorUserId: input.actorUserId, at: now });
      await auditTx(tx, input.actorUserId, "bulk_order.payment_link_created", sale.id, detail);
      return sale.id;
    });
    return { ok: true, bulkSaleId, orderCode, token };
  } catch (err) {
    // The same form sent twice: the first one made the order.
    const again = await priorByRequestKey(db, input.requestKey);
    if (again) return again;
    if (isUniqueViolation(err)) return { ok: false, error: "Something clashed while saving. Try again." };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Payment check
// ---------------------------------------------------------------------------

export type ConfirmResult =
  | { kind: "not_found" }
  | { kind: "paid"; totalCents: number; orderCode: string; alsoReview?: ReviewReason }
  | { kind: "already" }
  | { kind: "unpaid"; providerStatus: string }
  /** `fresh` is true only on the check that opened the review, so alerts go out once. */
  | { kind: "review"; reason: ReviewReason; fresh: boolean; orderCode: string }
  | { kind: "closed"; status: WholesaleStatus };

async function loadSale(db: Database | Tx, bulkSaleId: string) {
  const [row] = await db
    .select({ sale: bulkSales, link: bulkPaymentLinks })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
  return row ?? null;
}

/** Revenue minus stock cost as known at the moment of payment. Reference only, like a typed profit. */
async function profitAtPayment(tx: Tx, bulkSaleId: string, productId: string, totalCents: number, quantity: number): Promise<number> {
  const [p] = await tx.select({ c: products.costCents }).from(products).where(eq(products.id, productId));
  const slots = await tx
    .select({ stockAccountId: accountSlots.stockAccountId, unitCostCents: accountSlots.unitCostCents })
    .from(accountSlots)
    .where(and(eq(accountSlots.bulkSaleId, bulkSaleId), isNull(accountSlots.replacesSlotId)));
  const assigned = slots.filter((s) => s.stockAccountId);
  const cost = assigned.reduce((t, s) => t + (s.unitCostCents ?? 0), 0) + Math.max(0, quantity - assigned.length) * (p?.c ?? 0);
  return totalCents - cost;
}

type Decided = { kind: "paid" } | { kind: "review"; reason: ReviewReason } | { kind: "noop" };

/**
 * One processor checkout says PAID. Decide, under a lock on the bulk order,
 * what that means: settle the order once, or open a review. An attempt that
 * was already decided is never acted on a second time.
 */
async function decidePaidAttempt(
  db: Database,
  bulkSaleId: string,
  attemptId: string,
  paid: { cents: number; currency: string },
  now: Date,
  actorUserId: string | null,
): Promise<Decided> {
  return db.transaction(async (tx) => {
    const [sale] = await tx.select().from(bulkSales).where(eq(bulkSales.id, bulkSaleId)).for("update");
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    const [attempt] = await tx.select().from(bulkPaymentAttempts).where(eq(bulkPaymentAttempts.id, attemptId)).for("update");
    if (!sale || !link || !attempt || attempt.bulkSaleId !== bulkSaleId || attempt.outcome) return { kind: "noop" };
    const current = sale.paymentStatus as WholesaleStatus;

    const review = async (reason: ReviewReason): Promise<Decided> => {
      // A paid order stays paid: its one payment is real. Everything else
      // waits in payment review until a person looks at it.
      if (current !== "paid") {
        await tx.update(bulkSales).set({ paymentStatus: "payment_review" }).where(eq(bulkSales.id, bulkSaleId));
      }
      await tx
        .update(bulkPaymentLinks)
        .set({ reviewReason: reason, reviewOpenedAt: now, reviewResolvedAt: null, lastCheckedAt: now })
        .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
      await tx.update(bulkPaymentAttempts).set({ outcome: "review", lastStatus: "PAID" }).where(eq(bulkPaymentAttempts.id, attemptId));
      const detail = { reason, expectedCents: link.totalCents, paidCents: paid.cents, paidCurrency: paid.currency, statusBefore: current };
      await event(tx, bulkSaleId, "payment_review", { amountCents: paid.cents, providerReference: attempt.blitzOrderId, detail, at: now });
      await auditTx(tx, null, "bulk_order.payment_review", bulkSaleId, { orderCode: link.orderCode, ...detail });
      return { kind: "review", reason };
    };

    if (paid.currency && paid.currency !== CURRENCY) return review("currency_mismatch");
    if (paid.cents !== link.totalCents) return review("amount_mismatch");
    // Right amount, but the processor named no currency: never settled
    // automatically. A person can accept it, since we opened it in USD.
    if (!paid.currency) return review("currency_missing");
    if (current === "paid" || current === "payment_review") return review("duplicate_payment");
    if (current === "cancelled") return review("paid_after_cancel");
    if (current === "expired" || now.getTime() > link.expiresAt.getTime()) return review("paid_after_expiry");

    // Unpaid, inside its window, exact total in USD on a checkout we opened
    // for this order. The conditional update lets one caller through.
    const profitCents = await profitAtPayment(tx, bulkSaleId, link.productId, link.totalCents, link.quantity);
    const flipped = await tx
      .update(bulkSales)
      .set({ paymentStatus: "paid", soldAt: now, profitCents })
      .where(and(eq(bulkSales.id, bulkSaleId), eq(bulkSales.paymentStatus, "unpaid")))
      .returning({ id: bulkSales.id });
    if (!flipped.length) return { kind: "noop" };
    await tx
      .update(bulkPaymentLinks)
      .set({ paidAt: now, providerReference: attempt.blitzOrderId, lastCheckedAt: now })
      .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    await tx.update(bulkPaymentAttempts).set({ outcome: "settled", lastStatus: "PAID" }).where(eq(bulkPaymentAttempts.id, attemptId));
    // One paid event per bulk order: the unique index refuses a second.
    await event(tx, bulkSaleId, "paid", { amountCents: link.totalCents, providerReference: attempt.blitzOrderId, detail: { currency: CURRENCY }, actorUserId, at: now });
    await auditTx(tx, actorUserId, "bulk_order.paid", bulkSaleId, { orderCode: link.orderCode, totalCents: link.totalCents, currency: CURRENCY });
    return { kind: "paid" };
  });
}

/**
 * Ask the processor about every open checkout of one wholesale order and act
 * on what it says. The return page, the signed webhook, the hourly sweep and
 * the admin's Check payment button all come here, at the same time if they
 * like: the order is marked paid once and its revenue is recognised once.
 */
export async function confirmWholesalePayment(db: Database, bulkSaleId: string, deps: Deps): Promise<ConfirmResult> {
  const now = deps.now?.() ?? new Date();
  const row = await loadSale(db, bulkSaleId);
  if (!row) return { kind: "not_found" };
  const open = await db
    .select()
    .from(bulkPaymentAttempts)
    .where(and(eq(bulkPaymentAttempts.bulkSaleId, bulkSaleId), isNull(bulkPaymentAttempts.outcome)))
    .orderBy(asc(bulkPaymentAttempts.createdAt));

  let settled = false;
  let review: ReviewReason | null = null;
  let providerStatus = "";
  for (const a of open) {
    // Proof is only ever the processor's own answer for an order id we stored.
    const s = await deps.provider.getStatus(a.blitzOrderId);
    providerStatus = s.status || "unknown";
    if (s.status !== "PAID") {
      if (a.lastStatus !== providerStatus) {
        await db.update(bulkPaymentAttempts).set({ lastStatus: providerStatus }).where(eq(bulkPaymentAttempts.id, a.id));
      }
      continue;
    }
    const d = await decidePaidAttempt(db, bulkSaleId, a.id, { cents: s.amountMinorUnits, currency: s.currency }, now, null);
    if (d.kind === "paid") settled = true;
    if (d.kind === "review") review = d.reason;
  }
  await db.update(bulkPaymentLinks).set({ lastCheckedAt: now }).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));

  const { link } = row;
  if (settled) return { kind: "paid", totalCents: link.totalCents, orderCode: link.orderCode, ...(review ? { alsoReview: review } : {}) };
  if (review) return { kind: "review", reason: review, fresh: true, orderCode: link.orderCode };
  const after = await loadSale(db, bulkSaleId);
  const status = (after?.sale.paymentStatus ?? "unpaid") as WholesaleStatus;
  if (status === "paid") return { kind: "already" };
  if (status === "payment_review") {
    return { kind: "review", reason: (after?.link.reviewReason ?? "amount_mismatch") as ReviewReason, fresh: false, orderCode: link.orderCode };
  }
  if (status === "unpaid") return { kind: "unpaid", providerStatus: providerStatus || "unknown" };
  return { kind: "closed", status };
}

/** Moves an unpaid order past its date to expired. Stock is left exactly where it is. */
export async function expireIfDue(db: Database, bulkSaleId: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    if (!link || now.getTime() <= link.expiresAt.getTime()) return false;
    const flipped = await tx
      .update(bulkSales)
      .set({ paymentStatus: "expired" })
      .where(and(eq(bulkSales.id, bulkSaleId), eq(bulkSales.paymentStatus, "unpaid")))
      .returning({ id: bulkSales.id });
    if (!flipped.length) return false;
    await event(tx, bulkSaleId, "expired", { detail: { expiresAt: link.expiresAt.toISOString() }, at: now });
    await auditTx(tx, null, "bulk_order.payment_link_expired", bulkSaleId, { orderCode: link.orderCode });
    return true;
  });
}

/** Check one order with the processor, then expire it if it is unpaid and past its date. */
export async function checkWholesaleOrder(db: Database, bulkSaleId: string, deps: Deps): Promise<ConfirmResult> {
  const now = deps.now?.() ?? new Date();
  const r = await confirmWholesalePayment(db, bulkSaleId, deps);
  if (r.kind === "unpaid" && (await expireIfDue(db, bulkSaleId, now))) return { kind: "closed", status: "expired" };
  return r;
}

export type WholesaleSweep = { checked: number; paid: number; review: number; expired: number; errors: number; results: ConfirmResult[] };

/**
 * Check every wholesale order that could still receive money: unpaid ones,
 * and closed ones that still have an open checkout at the processor (a buyer
 * can finish paying after a link expired or was cancelled).
 */
export async function sweepWholesaleOrders(
  db: Database,
  deps: Deps,
  cap = 40,
  onResult?: (bulkSaleId: string, r: ConfirmResult) => Promise<void>,
): Promise<WholesaleSweep> {
  const now = deps.now?.() ?? new Date();
  const out: WholesaleSweep = { checked: 0, paid: 0, review: 0, expired: 0, errors: 0, results: [] };
  const since = new Date(now.getTime() - WATCH_DAYS * 86_400_000);
  const rows = await db
    .selectDistinct({ id: bulkPaymentLinks.bulkSaleId, lastCheckedAt: bulkPaymentLinks.lastCheckedAt })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .innerJoin(bulkPaymentAttempts, eq(bulkPaymentAttempts.bulkSaleId, bulkPaymentLinks.bulkSaleId))
    .where(
      and(
        isNull(bulkPaymentAttempts.outcome),
        or(eq(bulkSales.paymentStatus, "unpaid"), gt(bulkPaymentAttempts.createdAt, since)),
      ),
    )
    .orderBy(sql`${bulkPaymentLinks.lastCheckedAt} asc nulls first`)
    .limit(cap);
  for (const r of rows) {
    out.checked++;
    try {
      const res = await checkWholesaleOrder(db, r.id, deps);
      out.results.push(res);
      await onResult?.(r.id, res);
      if (res.kind === "paid") out.paid++;
      if (res.kind === "review" && res.fresh) out.review++;
      if (res.kind === "closed" && res.status === "expired") out.expired++;
    } catch (e) {
      out.errors++;
      console.error("[wholesale sweep]", r.id, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Buyer side
// ---------------------------------------------------------------------------

export type OpenCheckoutResult =
  | { ok: true; url: string }
  | { ok: false; reason: "not_found" | "not_payable" | "unavailable" }
  /** The processor already shows a payment: check the order, don't open another checkout. */
  | { ok: false; reason: "payment_found"; bulkSaleId: string };

/** Processor statuses after which a checkout can no longer be paid. */
const CHECKOUT_DEAD = new Set(["EXPIRED", "CANCELLED", "CANCELED", "FAILED", "DECLINED"]);

/**
 * Where to send the buyer when they press Pay. Only an unpaid order inside
 * its window gets a checkout.
 *
 * - If the processor already shows a payment on any checkout of this order,
 *   no new checkout is opened, so the buyer can't pay twice by pressing Pay
 *   again.
 * - Otherwise the processor is asked again with the same idempotency key,
 *   so it hands back the same order.
 * - If that checkout has died at the processor (expired, cancelled, failed)
 *   while our link is still open, a new one is opened under a new key, so
 *   the link stays payable for its whole window.
 *
 * Every checkout the buyer is sent to is on file for this exact order first.
 */
export async function openWholesaleCheckout(db: Database, token: string, deps: Deps): Promise<OpenCheckoutResult> {
  const now = deps.now?.() ?? new Date();
  const [row] = await db
    .select({ sale: bulkSales, link: bulkPaymentLinks })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .where(eq(bulkPaymentLinks.token, token));
  if (!row) return { ok: false, reason: "not_found" };
  const { sale, link } = row;
  if (effectiveStatus(sale.paymentStatus, link.expiresAt, now) !== "unpaid") return { ok: false, reason: "not_payable" };
  const attempts = await db
    .select()
    .from(bulkPaymentAttempts)
    .where(eq(bulkPaymentAttempts.bulkSaleId, sale.id))
    .orderBy(desc(bulkPaymentAttempts.createdAt), desc(bulkPaymentAttempts.id));
  const latest = attempts[0];
  if (!latest) return { ok: false, reason: "unavailable" };

  let latestDead = false;
  for (const a of attempts) {
    if (a.outcome) continue;
    try {
      const st = await deps.provider.getStatus(a.blitzOrderId);
      if (st.status === "PAID") return { ok: false, reason: "payment_found", bulkSaleId: sale.id };
      if (a.id === latest.id && CHECKOUT_DEAD.has(st.status)) latestDead = true;
      if (st.status && st.status !== a.lastStatus) {
        await db.update(bulkPaymentAttempts).set({ lastStatus: st.status }).where(eq(bulkPaymentAttempts.id, a.id));
      }
    } catch (e) {
      // Not knowing is fine here: payment is only ever settled by a later check.
      console.error("[wholesale] status not read before checkout:", e instanceof Error ? e.message : e);
    }
  }
  // A dead checkout gets a fresh key; a live one keeps the key it was opened with.
  const attemptNo = latestDead ? attempts.length + 1 : undefined;

  const ask = (only: Processor) =>
    deps.provider.createCheckout({
      orderCode: link.orderCode,
      totalCents: link.totalCents,
      returnUrl: `${deps.appUrl}${payPath(link.token)}/return`,
      only,
      ...(attemptNo ? { attempt: attemptNo } : {}),
    });
  let fresh: Awaited<ReturnType<WholesaleProvider["createCheckout"]>> | null = null;
  try {
    fresh = await ask(latest.processor as Processor);
  } catch (e) {
    if ((e as { status?: number } | null)?.status === 409) {
      // The processor switched this card processor off on its side. The
      // other one is still a real checkout, checked the same way.
      try {
        fresh = await ask(latest.processor === "STRIPE" ? "PAYPAL" : "STRIPE");
      } catch (e2) {
        console.error("[wholesale] checkout refused on both processors:", e2 instanceof Error ? e2.message : e2);
        return { ok: false, reason: "unavailable" };
      }
    } else {
      console.error("[wholesale] checkout could not be reopened:", e instanceof Error ? e.message : e);
    }
  }
  // The processor could not be reached: the checkout already on file is
  // still good, unless it is the one that died.
  if (!fresh) return latestDead ? { ok: false, reason: "unavailable" } : { ok: true, url: latest.checkoutUrl };
  if (!/^https:\/\//i.test(fresh.url)) return { ok: false, reason: "unavailable" };

  const known = attempts.find((a) => a.blitzOrderId === fresh.orderId);
  if (!known) {
    const saved = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(bulkPaymentAttempts)
        .values({
          bulkSaleId: sale.id,
          blitzOrderId: fresh.orderId,
          processor: fresh.processor,
          idempotencyKey: fresh.idempotencyKey,
          checkoutUrl: fresh.url,
          createdAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: bulkPaymentAttempts.id });
      if (made) await event(tx, sale.id, "checkout_attempt", { providerReference: fresh.orderId, detail: { processor: fresh.processor }, at: now });
      const [mine] = await tx
        .select({ id: bulkPaymentAttempts.id })
        .from(bulkPaymentAttempts)
        .where(and(eq(bulkPaymentAttempts.blitzOrderId, fresh.orderId), eq(bulkPaymentAttempts.bulkSaleId, sale.id)));
      return Boolean(mine);
    });
    // Never send a buyer to a checkout we could not put on file for this order.
    if (!saved) return latestDead ? { ok: false, reason: "unavailable" } : { ok: true, url: latest.checkoutUrl };
  }
  return { ok: true, url: fresh.url };
}

export type PublicOrder = {
  orderCode: string;
  partnerName: string;
  productName: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  currency: string;
  status: WholesaleStatus;
  expiresAt: Date;
  paidAt: Date | null;
};

/** What the private payment page shows. A read only: opening the page changes nothing. */
export async function publicOrderByToken(db: Database, token: string, now: Date = new Date()): Promise<PublicOrder | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [r] = await db
    .select({
      orderCode: bulkPaymentLinks.orderCode,
      partnerName: partners.businessName,
      productName: products.name,
      quantity: bulkPaymentLinks.quantity,
      unitPriceCents: bulkPaymentLinks.unitPriceCents,
      totalCents: bulkPaymentLinks.totalCents,
      currency: bulkPaymentLinks.currency,
      status: bulkSales.paymentStatus,
      expiresAt: bulkPaymentLinks.expiresAt,
      paidAt: bulkPaymentLinks.paidAt,
    })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
    .innerJoin(products, eq(products.id, bulkPaymentLinks.productId))
    .where(eq(bulkPaymentLinks.token, token));
  return r ? { ...r, status: effectiveStatus(r.status, r.expiresAt, now) } : null;
}

export async function bulkSaleIdByToken(db: Database, token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [r] = await db.select({ id: bulkPaymentLinks.bulkSaleId }).from(bulkPaymentLinks).where(eq(bulkPaymentLinks.token, token));
  return r?.id ?? null;
}

// ---------------------------------------------------------------------------
// Admin decisions
// ---------------------------------------------------------------------------

export type AdminResult = { ok: true; message?: string } | { ok: false; error: string };

/**
 * Cancel an unpaid or expired link. Stock that was held but not handed over
 * goes back to available stock; a unit already recorded as delivered stays
 * on the order, because it is really with the student. The processor is
 * asked first, so a payment that has just landed is never cancelled over.
 */
export async function cancelWholesaleOrder(db: Database, bulkSaleId: string, actorUserId: string | null, deps: Deps): Promise<AdminResult> {
  const now = deps.now?.() ?? new Date();
  try {
    const r = await confirmWholesalePayment(db, bulkSaleId, deps);
    if (r.kind === "not_found") return { ok: false, error: "That payment link no longer exists." };
    if (r.kind === "paid" || r.kind === "already") return { ok: false, error: "This order has just been paid, so it was not cancelled." };
    if (r.kind === "review") return { ok: false, error: "A payment arrived on this link, so it was not cancelled. It is now in payment review." };
  } catch (e) {
    // The processor can't be reached. Cancelling is still safe: a payment
    // that lands later goes to payment review instead of settling.
    console.error("[wholesale] cancel went ahead without a processor check:", e instanceof Error ? e.message : e);
  }
  return db.transaction(async (tx) => {
    const [sale] = await tx.select().from(bulkSales).where(eq(bulkSales.id, bulkSaleId)).for("update");
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    if (!sale || !link) return { ok: false, error: "That payment link no longer exists." };
    if (sale.paymentStatus !== "unpaid" && sale.paymentStatus !== "expired") {
      return { ok: false, error: `This order is ${STATUS_LABEL[sale.paymentStatus as WholesaleStatus].toLowerCase()}, so it can't be cancelled.` };
    }
    await tx.update(bulkSales).set({ paymentStatus: "cancelled" }).where(eq(bulkSales.id, bulkSaleId));
    await tx.update(bulkPaymentLinks).set({ cancelledAt: now }).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    const slots = await tx.select().from(accountSlots).where(eq(accountSlots.bulkSaleId, bulkSaleId)).for("update");
    let returned = 0;
    let keptDelivered = 0;
    for (const s of slots) {
      if (s.deliveredAt) keptDelivered++;
      else if (s.stockAccountId) {
        await unassignInTx(tx, s, actorUserId);
        returned++;
      }
    }
    const detail = { statusBefore: sale.paymentStatus, stockReturned: returned, deliveredKept: keptDelivered };
    await event(tx, bulkSaleId, "cancelled", { detail, actorUserId, at: now });
    await auditTx(tx, actorUserId, "bulk_order.payment_link_cancelled", bulkSaleId, { orderCode: link.orderCode, ...detail });
    const parts = ["Link cancelled."];
    if (returned) parts.push(`${returned} held ${returned === 1 ? "account" : "accounts"} went back to available stock.`);
    if (keptDelivered) parts.push(`${keptDelivered} already delivered ${keptDelivered === 1 ? "account stays" : "accounts stay"} on this order.`);
    return { ok: true, message: parts.join(" ") };
  });
}

/**
 * Accept a payment that sits in review because it arrived after the link
 * expired or was cancelled, or because the processor named no currency.
 * The processor is asked again, and only one payment for the exact total
 * can be accepted. A wrong amount or a named currency other than USD can
 * never be accepted.
 */

export const ACCEPTABLE_REVIEW: ReviewReason[] = ["paid_after_expiry", "paid_after_cancel", "currency_missing"];

export async function acceptReviewedPayment(db: Database, bulkSaleId: string, actorUserId: string | null, deps: Deps): Promise<AdminResult> {
  const now = deps.now?.() ?? new Date();
  const row = await loadSale(db, bulkSaleId);
  if (!row) return { ok: false, error: "That payment link no longer exists." };
  if (row.sale.paymentStatus !== "payment_review") return { ok: false, error: "This order is not in payment review." };
  if (!ACCEPTABLE_REVIEW.includes(row.link.reviewReason as ReviewReason)) {
    return { ok: false, error: "This payment can't be accepted. Refund it in Blitz, close the review and make a new link." };
  }
  const attempts = await db.select().from(bulkPaymentAttempts).where(eq(bulkPaymentAttempts.bulkSaleId, bulkSaleId));
  const paid: { id: string; orderId: string; exact: boolean }[] = [];
  for (const a of attempts) {
    const s = await deps.provider.getStatus(a.blitzOrderId);
    if (s.status === "PAID") {
      // A blank currency is only tolerated here, where a person is deciding.
      paid.push({ id: a.id, orderId: a.blitzOrderId, exact: s.amountMinorUnits === row.link.totalCents && (s.currency === CURRENCY || s.currency === "") });
    }
  }
  if (paid.length === 0) return { ok: false, error: "Blitz no longer shows a payment on this order, so there is nothing to accept." };
  if (paid.length > 1) return { ok: false, error: "Blitz shows more than one payment on this order. Refund the extra one in Blitz first, then try again." };
  if (!paid[0].exact) return { ok: false, error: "The payment is not for this order's exact total in USD, so it can't be accepted. Refund it in Blitz and make a new link." };

  return db.transaction(async (tx) => {
    const [sale] = await tx.select().from(bulkSales).where(eq(bulkSales.id, bulkSaleId)).for("update");
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    if (!sale || !link || sale.paymentStatus !== "payment_review") return { ok: false, error: "This order is not in payment review." };
    const profitCents = await profitAtPayment(tx, bulkSaleId, link.productId, link.totalCents, link.quantity);
    const flipped = await tx
      .update(bulkSales)
      .set({ paymentStatus: "paid", soldAt: now, profitCents })
      .where(and(eq(bulkSales.id, bulkSaleId), eq(bulkSales.paymentStatus, "payment_review")))
      .returning({ id: bulkSales.id });
    if (!flipped.length) return { ok: false, error: "This order is not in payment review." };
    await tx
      .update(bulkPaymentLinks)
      .set({ paidAt: now, providerReference: paid[0].orderId, reviewResolvedAt: now })
      .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    await tx.update(bulkPaymentAttempts).set({ outcome: "settled", lastStatus: "PAID" }).where(eq(bulkPaymentAttempts.id, paid[0].id));
    const detail = { currency: CURRENCY, acceptedFromReview: link.reviewReason };
    await event(tx, bulkSaleId, "paid", { amountCents: link.totalCents, providerReference: paid[0].orderId, detail, actorUserId, at: now });
    await auditTx(tx, actorUserId, "bulk_order.review_payment_accepted", bulkSaleId, { orderCode: link.orderCode, totalCents: link.totalCents, reason: link.reviewReason });
    return { ok: true, message: "Payment accepted. The order is paid." };
  });
}

/**
 * Close a review without counting the payment (for example after refunding
 * it in Blitz). An order in payment review becomes cancelled; a paid order
 * that had a second payment stays paid. Nothing is refunded from here.
 */
export async function closeReview(db: Database, bulkSaleId: string, actorUserId: string | null, note: string, now: Date = new Date()): Promise<AdminResult> {
  const text = note.trim().slice(0, 500);
  if (text.length < 3) return { ok: false, error: "Say what was done, for example: refunded in Blitz." };
  return db.transaction(async (tx) => {
    const [sale] = await tx.select().from(bulkSales).where(eq(bulkSales.id, bulkSaleId)).for("update");
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    if (!sale || !link) return { ok: false, error: "That payment link no longer exists." };
    if (!link.reviewOpenedAt || link.reviewResolvedAt) return { ok: false, error: "There is no open review on this order." };
    const becomes = sale.paymentStatus === "payment_review" ? "cancelled" : sale.paymentStatus;
    if (sale.paymentStatus === "payment_review") {
      await tx.update(bulkSales).set({ paymentStatus: "cancelled" }).where(eq(bulkSales.id, bulkSaleId));
    }
    await tx
      .update(bulkPaymentLinks)
      .set({ reviewResolvedAt: now, ...(becomes === "cancelled" && !link.cancelledAt ? { cancelledAt: now } : {}) })
      .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
    const detail = { reason: link.reviewReason, note: text, statusAfter: becomes };
    await event(tx, bulkSaleId, "review_closed", { detail, actorUserId, at: now });
    await auditTx(tx, actorUserId, "bulk_order.review_closed", bulkSaleId, { orderCode: link.orderCode, ...detail });
    return { ok: true, message: becomes === "cancelled" ? "Review closed. The order is cancelled and nothing was counted." : "Review closed." };
  });
}

/**
 * The one way to record a delivery on an order that is not paid: a unit
 * that was genuinely handed to the student before the link existed. The
 * admin confirms it, says why, and gives the day it really happened. The
 * warranty runs from that day and payment later never moves it. Nothing is
 * sent to anyone. Who, when and why go into the ledger and the audit log in
 * the same transaction as the change.
 */
export async function recordPrepaidDelivery(
  db: Database,
  input: { slotId: string; at: Date; reason: string; confirmed: boolean; actorUserId: string | null },
  now: Date = new Date(),
): Promise<AdminResult> {
  const reason = input.reason.trim().slice(0, 500);
  if (!input.confirmed) return { ok: false, error: "Tick the box to confirm this unit was already handed over." };
  if (reason.length < 5) return { ok: false, error: "Say why this unit was handed over before payment." };
  if (Number.isNaN(input.at.getTime()) || input.at.getTime() > now.getTime()) {
    return { ok: false, error: "Pick the day it was really delivered. It can't be in the future." };
  }
  return db.transaction(async (tx) => {
    const [slot] = await tx.select().from(accountSlots).where(eq(accountSlots.id, input.slotId)).for("update");
    if (!slot || !slot.bulkSaleId) return { ok: false, error: "That account slot no longer exists." };
    const [sale] = await tx.select().from(bulkSales).where(eq(bulkSales.id, slot.bulkSaleId)).for("update");
    const [link] = await tx.select().from(bulkPaymentLinks).where(eq(bulkPaymentLinks.bulkSaleId, slot.bulkSaleId));
    if (!sale || !link) return { ok: false, error: "This is only for bulk orders made from a payment link." };
    if (sale.paymentStatus !== "unpaid") {
      return { ok: false, error: sale.paymentStatus === "paid" ? "This order is paid. Use Mark this account delivered." : "This is only for an order that is still unpaid." };
    }
    if (slot.replacesSlotId) return { ok: false, error: "A replacement can't be recorded this way." };
    if (!slot.stockAccountId) return { ok: false, error: "Assign the stock account that was handed over to this slot first." };
    if (slot.deliveredAt) return { ok: false, error: "This account already has a delivery date. It was left as it is." };
    const [done] = await tx
      .update(accountSlots)
      .set({ deliveredAt: input.at })
      .where(and(eq(accountSlots.id, slot.id), isNull(accountSlots.deliveredAt)))
      .returning({ id: accountSlots.id });
    if (!done) return { ok: false, error: "This account already has a delivery date. It was left as it is." };
    const detail = { slotId: slot.id, position: slot.position, deliveredAt: input.at.toISOString(), reason, stockAccountId: slot.stockAccountId };
    await event(tx, sale.id, "delivered_before_payment", { detail, actorUserId: input.actorUserId, at: now });
    await auditTx(tx, input.actorUserId, "bulk_order.delivered_before_payment", sale.id, { orderCode: link.orderCode, ...detail });
    return { ok: true, message: "Recorded. Nothing was sent to anyone." };
  });
}

// ---------------------------------------------------------------------------
// Admin reads
// ---------------------------------------------------------------------------

/** Everything the admin's payment card shows for one bulk order, or null when it has no link. */
export async function wholesaleDetail(db: Database, bulkSaleId: string, now: Date = new Date()) {
  const [r] = await db
    .select({ link: bulkPaymentLinks, status: bulkSales.paymentStatus, partnerName: partners.businessName, productName: products.name })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
    .innerJoin(products, eq(products.id, bulkPaymentLinks.productId))
    .where(eq(bulkPaymentLinks.bulkSaleId, bulkSaleId));
  if (!r) return null;
  const [attempts, events] = await Promise.all([
    db
      .select({ blitzOrderId: bulkPaymentAttempts.blitzOrderId, processor: bulkPaymentAttempts.processor, lastStatus: bulkPaymentAttempts.lastStatus, outcome: bulkPaymentAttempts.outcome })
      .from(bulkPaymentAttempts)
      .where(eq(bulkPaymentAttempts.bulkSaleId, bulkSaleId))
      .orderBy(asc(bulkPaymentAttempts.createdAt), asc(bulkPaymentAttempts.id)),
    db
      .select({ type: bulkPaymentEvents.type, amountCents: bulkPaymentEvents.amountCents, detail: bulkPaymentEvents.detail, createdAt: bulkPaymentEvents.createdAt })
      .from(bulkPaymentEvents)
      .where(eq(bulkPaymentEvents.bulkSaleId, bulkSaleId))
      .orderBy(desc(bulkPaymentEvents.createdAt)),
  ]);
  return {
    ...r.link,
    storedStatus: r.status as WholesaleStatus,
    status: effectiveStatus(r.status, r.link.expiresAt, now),
    reviewOpen: Boolean(r.link.reviewOpenedAt && !r.link.reviewResolvedAt),
    partnerName: r.partnerName,
    productName: r.productName,
    attempts,
    events,
  };
}

export type WholesaleSummary = {
  bulkSaleId: string;
  orderCode: string;
  token: string;
  status: WholesaleStatus;
  reviewOpen: boolean;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  productName: string;
  expiresAt: Date;
  paidAt: Date | null;
  createdAt: Date;
};

/** Payment link orders by bulk order id (for lists), or all of one partner's. */
export async function wholesaleSummaries(
  db: Database,
  where: { bulkSaleIds: string[] } | { partnerId: string },
  now: Date = new Date(),
): Promise<WholesaleSummary[]> {
  if ("bulkSaleIds" in where && !where.bulkSaleIds.length) return [];
  const rows = await db
    .select({
      bulkSaleId: bulkPaymentLinks.bulkSaleId,
      orderCode: bulkPaymentLinks.orderCode,
      token: bulkPaymentLinks.token,
      status: bulkSales.paymentStatus,
      reviewOpenedAt: bulkPaymentLinks.reviewOpenedAt,
      reviewResolvedAt: bulkPaymentLinks.reviewResolvedAt,
      quantity: bulkPaymentLinks.quantity,
      unitPriceCents: bulkPaymentLinks.unitPriceCents,
      totalCents: bulkPaymentLinks.totalCents,
      productName: products.name,
      expiresAt: bulkPaymentLinks.expiresAt,
      paidAt: bulkPaymentLinks.paidAt,
      createdAt: bulkPaymentLinks.createdAt,
    })
    .from(bulkPaymentLinks)
    .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId))
    .innerJoin(products, eq(products.id, bulkPaymentLinks.productId))
    .where("bulkSaleIds" in where ? inArray(bulkPaymentLinks.bulkSaleId, where.bulkSaleIds) : eq(bulkPaymentLinks.partnerId, where.partnerId))
    .orderBy(desc(bulkPaymentLinks.createdAt))
    .limit(200);
  return rows.map(({ reviewOpenedAt, reviewResolvedAt, status, ...r }) => ({
    ...r,
    status: effectiveStatus(status, r.expiresAt, now),
    reviewOpen: Boolean(reviewOpenedAt && !reviewResolvedAt),
  }));
}
