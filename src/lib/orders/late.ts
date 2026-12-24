import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { allOrderRows, lateness, type OrderRow } from "@/lib/admin/orders-view";
import { audit } from "@/lib/audit";
import { getDelivery, targetText } from "@/lib/delivery-window";
import { sendPushToAdmins } from "@/lib/push/send";

const LATE = "order.delivery_late_alert";
const PAST_TARGET = "order.delivery_target_alert";

/** One alert when an order passes the usual target and one when it passes its promise. Runs hourly. */
export async function alertLateOrders(now: Date = new Date()): Promise<{ late: number; pastTarget: number }> {
  const [rows, delivery] = await Promise.all([allOrderRows(db, now), getDelivery(db)]);
  const { late, pastTarget } = lateness(rows, delivery.targetMaxHours, now);
  const ids = [...late, ...pastTarget].map((r) => r.id);
  if (!ids.length) return { late: 0, pastTarget: 0 };
  const told = await db.select({ id: auditLogs.entityId, action: auditLogs.action }).from(auditLogs).where(and(inArray(auditLogs.action, [LATE, PAST_TARGET]), inArray(auditLogs.entityId, ids), eq(auditLogs.entityType, "order")));
  const seen = new Set(told.map((t) => `${t.action}:${t.id}`));
  const send = async (list: OrderRow[], action: string, title: string, body: (r: OrderRow) => string) => {
    const fresh = list.filter((r) => !seen.has(`${action}:${r.id}`));
    for (const r of fresh) {
      await audit({ action, entityType: "order", entityId: r.id, metadata: { orderCode: r.ref, dueAt: r.dueAt!.toISOString() } });
      await sendPushToAdmins({ title, body: body(r), url: r.href });
    }
    return fresh.length;
  };
  return {
    late: await send(late, LATE, "Order is late", (r) => `${r.ref} is past the delivery time the buyer was given. ${r.outstanding} still to deliver.`),
    pastTarget: await send(pastTarget, PAST_TARGET, "Order still to deliver", (r) => `${r.ref} is past the usual ${targetText(delivery)}. ${r.outstanding} still to deliver.`),
  };
}
