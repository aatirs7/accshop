import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs, orders, paymentSettings } from "@/lib/db/schema";
import { decryptCredential, encryptCredential } from "@/lib/crypto/credentials";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { sendPushToAdmins } from "@/lib/push/send";
import { audit } from "@/lib/audit";
import { markOrderPaid } from "./mark-paid";

/**
 * Blitz (useblitz.co) card checkout. Plain REST, no SDK.
 *
 * The key and webhook secret are pasted by the owner into the Blitz box in the
 * CRM and stored encrypted (payment_settings row "blitz"). A bk_test_ key talks
 * to the sandbox, a bk_live_ key to live.
 *
 * Proof of payment is only ever Blitz's order status endpoint for the exact
 * order id we stored on our order, at exactly our total, in USD. The return URL,
 * the webhook and the sweep are just triggers to go and check.
 */

const LIVE_API = "https://api.nest.useblitz.co";
const SANDBOX_API = "https://api.sandbox.useblitz.co";
const ROW = "blitz";
const AAD = "payment-settings:blitz";

export type BlitzProcessor = "STRIPE" | "PAYPAL";

export interface BlitzConfig {
  apiKey: string;
  webhookSecret: string | null;
  processor: BlitzProcessor;
  apiBase: string;
}

export interface BlitzPublicSettings {
  enabled: boolean;
  processor: BlitzProcessor;
  keyHint: string | null;
  keyMode: "live" | "test" | null;
  hasWebhookSecret: boolean;
  updatedAt: Date | null;
}

export function keyMode(apiKey: string): "live" | "test" | null {
  if (apiKey.startsWith("bk_live_")) return "live";
  if (apiKey.startsWith("bk_test_")) return "test";
  return null;
}

/** What the admin may see. Never includes a secret. */
export async function blitzPublicSettings(): Promise<BlitzPublicSettings> {
  const row = await db.query.paymentSettings.findFirst({ where: eq(paymentSettings.id, ROW) });
  return {
    enabled: row?.enabled ?? false,
    processor: row?.processor === "PAYPAL" ? "PAYPAL" : "STRIPE",
    keyHint: row?.keyHint ?? null,
    keyMode: row?.keyMode === "live" || row?.keyMode === "test" ? row.keyMode : null,
    hasWebhookSecret: row?.hasWebhookSecret ?? false,
    updatedAt: row?.updatedAt ?? null,
  };
}

async function loadSecrets(): Promise<{ apiKey: string; webhookSecret: string } | null> {
  const row = await db.query.paymentSettings.findFirst({ where: eq(paymentSettings.id, ROW) });
  if (!row?.secretCiphertext || !row.secretIv || !row.secretAuthTag || !row.keyVersion) return null;
  const payload = decryptCredential(
    { ciphertext: row.secretCiphertext, iv: row.secretIv, authTag: row.secretAuthTag, keyVersion: row.keyVersion },
    AAD,
  );
  const get = (label: string) => payload.fields.find((f) => f.label === label)?.value ?? "";
  return { apiKey: get("apiKey"), webhookSecret: get("webhookSecret") };
}

/** Full config for server-side calls, or null when Blitz has no key. */
export async function blitzConfig(): Promise<BlitzConfig | null> {
  const [secrets, pub] = await Promise.all([loadSecrets(), blitzPublicSettings()]);
  if (!secrets?.apiKey) return null;
  return {
    apiKey: secrets.apiKey,
    webhookSecret: secrets.webhookSecret || null,
    processor: pub.processor,
    apiBase: keyMode(secrets.apiKey) === "test" ? SANDBOX_API : LIVE_API,
  };
}

/** Card checkout is live only when switched on AND a key is saved. */
export async function blitzLive(): Promise<boolean> {
  return (await cardState()) === "on";
}

export type CardState = "on" | "paused" | "off";
/** paused: set up, and switched off for now. Open card pages, the webhook and the hourly check work the same in every state. */
export async function cardState(): Promise<CardState> {
  const pub = await blitzPublicSettings();
  return !pub.keyHint ? "off" : pub.enabled ? "on" : "paused";
}

/**
 * Save settings. Blank secret fields keep what is stored, so the admin never
 * has to see or re-enter a key just to flip the switch.
 */
export async function saveBlitzSettings(input: {
  apiKey?: string;
  webhookSecret?: string;
  processor: BlitzProcessor;
  enabled: boolean;
  updatedBy: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const current = (await loadSecrets()) ?? { apiKey: "", webhookSecret: "" };
  const apiKey = input.apiKey?.trim() || current.apiKey;
  const webhookSecret = input.webhookSecret?.trim() || current.webhookSecret;
  if (input.apiKey?.trim() && !keyMode(apiKey)) {
    return { ok: false, error: "That doesn't look like a Blitz API key. It should start with bk_live_ or bk_test_." };
  }
  if (input.enabled && !apiKey) return { ok: false, error: "Add your Blitz API key before switching card checkout on." };

  const values: Partial<typeof paymentSettings.$inferInsert> = {
    enabled: input.enabled,
    processor: input.processor,
    updatedBy: input.updatedBy,
    updatedAt: new Date(),
  };
  if (apiKey) {
    const enc = encryptCredential({ fields: [{ label: "apiKey", value: apiKey }, { label: "webhookSecret", value: webhookSecret }] }, AAD);
    Object.assign(values, {
      secretCiphertext: enc.ciphertext,
      secretIv: enc.iv,
      secretAuthTag: enc.authTag,
      keyVersion: enc.keyVersion,
      keyHint: `…${apiKey.slice(-4)}`,
      keyMode: keyMode(apiKey),
      hasWebhookSecret: !!webhookSecret,
    });
  }
  await db
    .insert(paymentSettings)
    .values({ id: ROW, ...values })
    .onConflictDoUpdate({ target: paymentSettings.id, set: values });
  return { ok: true };
}

/** Forget the stored key and secret and switch card checkout off. */
export async function clearBlitzSecrets(updatedBy: string): Promise<void> {
  await db
    .update(paymentSettings)
    .set({
      enabled: false,
      secretCiphertext: null,
      secretIv: null,
      secretAuthTag: null,
      keyVersion: null,
      keyHint: null,
      keyMode: null,
      hasWebhookSecret: false,
      updatedBy,
      updatedAt: new Date(),
    })
    .where(eq(paymentSettings.id, ROW));
}

export class BlitzError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "BlitzError";
  }
}

/** Accepts both the documented { success, data } envelope and a raw object. */
function unwrap<T>(body: unknown): T {
  const b = body as { data?: unknown };
  return (b && typeof b === "object" && "data" in b && b.data && typeof b.data === "object" ? b.data : body) as T;
}

async function blitzFetch<T>(cfg: BlitzConfig, path: string, init: RequestInit = {}, auth = true): Promise<T> {
  const res = await fetch(`${cfg.apiBase}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      ...(init.headers ?? {}),
    },
    cache: "no-store",
    // A provider that hangs must not leave a buyer on a spinning button.
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const b = body as { message?: string | string[]; code?: string };
    const msg = Array.isArray(b.message) ? b.message.join("; ") : b.message;
    throw new BlitzError(`Blitz ${res.status}: ${msg ?? b.code ?? "request failed"}`, res.status);
  }
  return unwrap<T>(body);
}

/**
 * One Blitz checkout for one order. The idempotency key is the order code and
 * total, so a retry returns the same Blitz order instead of making a second.
 * `attempt` (2, 3, ...) changes the key after a failed try, when no page exists.
 */
export async function createBlitzCheckout(order: { orderCode: string; totalCents: number; attempt?: number }): Promise<{ url: string; orderId: string }> {
  const cfg = await blitzConfig();
  if (!cfg) throw new BlitzError("Blitz is not connected", 0);
  if (!Number.isInteger(order.totalCents) || order.totalCents <= 0) throw new BlitzError("Bad amount", 0);
  const primary = cfg.processor;
  const request = (provider: BlitzProcessor) =>
    blitzFetch<{ orderId?: string; redirectUrl?: string }>(cfg, "/api/commerce/integration/checkout", {
      method: "POST",
      body: JSON.stringify({
        amountMinorUnits: String(order.totalCents),
        currency: "USD",
        provider,
        returnUrl: `${env.APP_URL}/checkout/blitz/${order.orderCode}`,
        checkoutMode: "REDIRECT",
        externalOrderRef: order.orderCode,
        // The chosen processor keeps the original key so a retry reuses the
        // same Blitz order; the fallback gets its own so Blitz doesn't hand
        // back the refused one.
        idempotencyKey: `${order.orderCode.replace(/[^A-Z0-9]/gi, "")}a${order.totalCents}${provider === primary ? "" : `p${provider[0]}`}${
          order.attempt && order.attempt > 1 ? `n${order.attempt}` : ""
        }`,
      }),
    });
  let r: { orderId?: string; redirectUrl?: string };
  try {
    r = await request(primary);
  } catch (e) {
    // Blitz can switch one processor off on its side (409 "Card checkout is
    // not currently available"). The other one is still a real Blitz
    // checkout, confirmed the same way, so the buyer can still pay.
    if (!(e instanceof BlitzError) || e.status !== 409) throw e;
    const other: BlitzProcessor = primary === "STRIPE" ? "PAYPAL" : "STRIPE";
    console.warn(`[blitz] ${primary} refused (${e.message}); retrying with ${other}`);
    r = await request(other);
  }
  if (!r.orderId || !r.redirectUrl) throw new BlitzError("Blitz returned no checkout link", 0);
  return { url: r.redirectUrl, orderId: r.orderId };
}

/**
 * A Blitz checkout for a wholesale payment link. Same endpoint and the same
 * fields as the site checkout above, nothing more: an amount decided by our
 * server, USD, our own order code as the reference, and an idempotency key
 * made from that code and total so a retry returns the same Blitz order.
 * Wholesale codes start with WS, so a key can never match a site order's.
 *
 * Pass `only` to ask one processor and never the other. Without it, a 409
 * from the chosen processor is retried once on the other, like the site.
 * Pass `attempt` (2, 3, ...) to open a new checkout for the same order when
 * the earlier one can no longer be paid; it only changes the idempotency key.
 */
export async function createBlitzWholesaleCheckout(input: {
  orderCode: string;
  totalCents: number;
  returnUrl: string;
  only?: BlitzProcessor;
  attempt?: number;
}): Promise<{ url: string; orderId: string; processor: BlitzProcessor; idempotencyKey: string }> {
  const cfg = await blitzConfig();
  if (!cfg) throw new BlitzError("Blitz is not connected", 0);
  if (!Number.isInteger(input.totalCents) || input.totalCents <= 0) throw new BlitzError("Bad amount", 0);
  if (!/^WS-[0-9A-Z]{8}$/.test(input.orderCode)) throw new BlitzError("Bad wholesale order code", 0);
  const primary = input.only ?? cfg.processor;
  const keyFor = (provider: BlitzProcessor) =>
    `${input.orderCode.replace(/[^A-Z0-9]/gi, "")}a${input.totalCents}${provider === cfg.processor ? "" : `p${provider[0]}`}${
      input.attempt && input.attempt > 1 ? `n${Math.floor(input.attempt)}` : ""
    }`;
  const request = async (provider: BlitzProcessor) => {
    const idempotencyKey = keyFor(provider);
    const r = await blitzFetch<{ orderId?: string; redirectUrl?: string }>(cfg, "/api/commerce/integration/checkout", {
      method: "POST",
      body: JSON.stringify({
        amountMinorUnits: String(input.totalCents),
        currency: "USD",
        provider,
        returnUrl: input.returnUrl,
        checkoutMode: "REDIRECT",
        externalOrderRef: input.orderCode,
        idempotencyKey,
      }),
    });
    if (!r.orderId || !r.redirectUrl) throw new BlitzError("Blitz returned no checkout link", 0);
    return { url: r.redirectUrl, orderId: r.orderId, processor: provider, idempotencyKey };
  };
  try {
    return await request(primary);
  } catch (e) {
    if (input.only || !(e instanceof BlitzError) || e.status !== 409) throw e;
    const other: BlitzProcessor = primary === "STRIPE" ? "PAYPAL" : "STRIPE";
    console.warn(`[blitz] ${primary} refused (${e.message}); retrying with ${other}`);
    return request(other);
  }
}

export interface BlitzOrderStatus {
  status: string;
  amountMinorUnits: number;
  currency: string;
}

export async function getBlitzOrderStatus(orderId: string): Promise<BlitzOrderStatus> {
  const cfg = await blitzConfig();
  if (!cfg) throw new BlitzError("Blitz is not connected", 0);
  const r = await blitzFetch<{ status?: string; amountMinorUnits?: string | number; currency?: string }>(
    cfg,
    `/api/commerce/checkout/orders/${encodeURIComponent(orderId)}/status`,
    {},
    false,
  );
  return {
    status: String(r.status ?? "").toUpperCase(),
    amountMinorUnits: Number(r.amountMinorUnits),
    currency: String(r.currency ?? "").toUpperCase(),
  };
}

/**
 * Webhook signature: hex HMAC-SHA256 of `${timestamp}.${rawBody}` with the
 * signing secret, sent as X-Blitz-Signature with X-Blitz-Timestamp (seconds).
 */
export function verifyBlitzSignature(
  rawBody: string,
  signature: string | null,
  timestamp: string | null,
  secret: string | null,
): { ok: true } | { ok: false; reason: string } {
  if (!secret) return { ok: false, reason: "no webhook secret saved" };
  if (!signature || !timestamp) return { ok: false, reason: "missing signature headers" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 600) return { ok: false, reason: "stale timestamp" };
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const got = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(got, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "signature mismatch" };
  return { ok: true };
}

export type BlitzConfirm =
  | { kind: "paid" }
  | { kind: "already" }
  | { kind: "unpaid"; status: string }
  | { kind: "amount_mismatch" }
  | { kind: "not_blitz" };

/**
 * Check one order against Blitz and mark it paid if, and only if, Blitz says
 * the stored order id is PAID at exactly our total in USD. Safe to call from
 * the return page, the webhook and the sweep at the same time: markOrderPaid
 * only lets one caller through.
 */
export async function confirmBlitzOrder(orderCode: string): Promise<BlitzConfirm> {
  const order = await db.query.orders.findFirst({ where: eq(orders.orderCode, orderCode) });
  if (!order || order.paymentMethod !== "blitz" || !order.blitzOrderId) return { kind: "not_blitz" };
  if (order.paymentStatus === "paid") return { kind: "already" };
  const s = await getBlitzOrderStatus(order.blitzOrderId);
  if (s.status !== "PAID") return { kind: "unpaid", status: s.status || "unknown" };
  if (s.amountMinorUnits !== order.totalCents || (s.currency && s.currency !== "USD")) {
    // Alert once per order, not on every sweep.
    const [seen] = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "order.blitz_amount_mismatch"), eq(auditLogs.entityId, order.id)))
      .limit(1);
    if (seen) return { kind: "amount_mismatch" };
    await audit({
      action: "order.blitz_amount_mismatch",
      entityType: "order",
      entityId: order.id,
      metadata: { orderCode, expectedCents: order.totalCents, paidCents: s.amountMinorUnits, currency: s.currency },
    });
    await sendPushToAdmins({
      title: "Check a card payment",
      body: `${orderCode}: paid ${formatMoney(s.amountMinorUnits || 0)} but the order is ${formatMoney(order.totalCents)}. Not marked paid.`,
      url: `/admin/orders/${orderCode}`,
    });
    return { kind: "amount_mismatch" };
  }
  const r = await markOrderPaid(order.id, { method: "blitz", zelleReference: order.blitzOrderId, allowCancelled: true });
  return r.alreadyPaid ? { kind: "already" } : { kind: "paid" };
}

export interface BlitzSweep {
  checked: number;
  paid: number;
  mismatched: number;
  errors: number;
}

/**
 * Check every recent unpaid card order. Cancelled ones are included: a buyer
 * can still finish paying after an unpaid order expired.
 */
export async function sweepBlitzOrders(days = 7, cap = 60): Promise<BlitzSweep> {
  const out: BlitzSweep = { checked: 0, paid: 0, mismatched: 0, errors: 0 };
  if (!(await blitzConfig())) return out;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ orderCode: orders.orderCode })
    .from(orders)
    .where(
      and(
        eq(orders.paymentMethod, "blitz"),
        isNotNull(orders.blitzOrderId),
        inArray(orders.paymentStatus, ["pending", "cancelled"]),
        gte(orders.createdAt, since),
      ),
    )
    .limit(cap);
  for (const r of rows) {
    out.checked++;
    try {
      const res = await confirmBlitzOrder(r.orderCode);
      if (res.kind === "paid") out.paid++;
      if (res.kind === "amount_mismatch") out.mismatched++;
    } catch (e) {
      out.errors++;
      console.error("[blitz sweep]", r.orderCode, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
