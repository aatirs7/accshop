import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs, orders } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { formatMoney } from "@/lib/format";
import { sendPushToAdmins } from "@/lib/push/send";
import { activeAppRails } from "@/lib/payments/app-rails";

/**
 * When the card page cannot be opened the order is kept, not cancelled: the
 * buyer can try the card again or pay the same order from a payment app. The
 * owner gets the reason, on the phone and on Failed checkouts.
 */
export const CARD_NOT_OPENED = "order.card_not_opened";

/** An unpaid card order that never got a card page. Nothing can have been paid on it. */
export const isHeld = and(eq(orders.paymentStatus, "pending"), eq(orders.paymentMethod, "blitz"), isNull(orders.blitzOrderId))!;

/** Only apps that have taken real payments for the shop. Cash App never has. */
const PROVEN = new Set(["paypal", "venmo"]);
export const fallbackRails = () => activeAppRails().filter((r) => PROVEN.has(r.id));

/** The buyer's choices for an order whose card page did not open. */
export type HeldOrder = { orderCode: string; totalCents: number; methods: { id: string; label: string }[] };

export const heldOrder = (o: { orderCode: string; totalCents: number }): HeldOrder => ({
  orderCode: o.orderCode,
  totalCents: o.totalCents,
  methods: fallbackRails().map((r) => ({ id: r.id, label: r.label })),
});

/** What the provider said, short and without anything that looks like a key. */
export function cardFailureReason(err: unknown): string {
  const e = err as { name?: string; message?: string } | null;
  if (e?.name === "TimeoutError") return "The card provider did not answer in time.";
  if (e?.name !== "BlitzError") return "The card provider could not be reached.";
  return String(e.message ?? "The card provider refused.")
    .replace(/\b(bk|whsec|sk|pk)_[\w-]+/gi, "[key]")
    .replace(/\S+@\S+/g, "[email]")
    .slice(0, 200);
}

/** Which try this is, counted from the saved failures, so a retry is never answered with the stored refusal. */
export async function cardAttempt(orderId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, CARD_NOT_OPENED), eq(auditLogs.entityId, orderId)));
  return r.n + 1;
}

/**
 * Never throws: the buyer still gets their choices if the log or the alert fails. Saves the
 * reason every time and alerts once per order, so pressing again does not flood the phone.
 */
export async function cardNotOpened(order: { id: string; orderCode: string; totalCents: number }, err: unknown): Promise<void> {
  try {
    await saveAndAlert(order, cardFailureReason(err));
  } catch (e) {
    console.error("[card fallback]", order.orderCode, e instanceof Error ? e.message : e);
  }
}

async function saveAndAlert(order: { id: string; orderCode: string; totalCents: number }, reason: string): Promise<void> {
  const [seen] = await db
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, CARD_NOT_OPENED), eq(auditLogs.entityId, order.id)))
    .limit(1);
  await audit({ action: CARD_NOT_OPENED, entityType: "order", entityId: order.id, metadata: { orderCode: order.orderCode, reason } });
  if (seen) return;
  await sendPushToAdmins({
    title: "Card page did not open",
    body: `${order.orderCode}, ${formatMoney(order.totalCents)}. ${reason} The buyer was offered your other payment methods.`,
    url: `/admin/orders/${order.orderCode}`,
  });
}

/** The last saved reason per order. */
export async function cardFailureReasons(orderIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!orderIds.length) return out;
  const rows = await db
    .select({ id: auditLogs.entityId, metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, CARD_NOT_OPENED), inArray(auditLogs.entityId, orderIds)))
    .orderBy(auditLogs.createdAt);
  for (const r of rows) out.set(r.id!, String((r.metadata as { reason?: string } | null)?.reason ?? ""));
  return out;
}
