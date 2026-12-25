import type { Database } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { availableStockOptions, slotsForDeliverables } from "@/lib/inventory/slots";
import { assignedLabel, stockOptionLabels } from "@/lib/inventory/slot-view";
import type { DeliverUnit, DeliveryRow } from "@/components/admin/account-delivery-card";
import { SAME_EMAIL_MS, SETTLE_MS } from "./config";
import { accountsWord } from "./mail";
import { datesFor, deliveriesFor, recipientOf, unitsOf } from "./send";

const at = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** The provider's error names, in words. */
const PROBLEM: Record<string, string> = {
  not_switched_on: "These emails were switched off.",
  marked_not_arrived: "You said it did not arrive.",
  validation_error: "The email service did not accept the address.",
  rate_limit_exceeded: "Too many emails went out at once. Wait a minute.",
};
const problem = (name: string | null) => (name ? (PROBLEM[name] ?? "The email service refused it.") : null);

/** Everything the Deliver card on an order shows. Hints and dates only, never a sign-in detail or a link. */
export async function deliverCard(
  db: Database,
  order: { id: string; orderCode: string; quantity: number; productId: string; createdAt: Date; deliveredAt: Date | null; email: string | null; product: string },
  now = new Date(),
) {
  const [all, deliveries, stock] = await Promise.all([unitsOf(db, order.id), deliveriesFor(db, order.id), availableStockOptions(db)]);
  const slots = await slotsForDeliverables(db, all.map((u) => u.id));
  const busy = new Set(deliveries.flatMap((d) => d.units.filter((u) => u.active).map((u) => u.deliverableId)));
  const units: DeliverUnit[] = all
    .filter((u) => !u.deliveredAt && ["pending", "ready"].includes(u.status) && !busy.has(u.id))
    .map((u) => {
      const slot = slots.get(u.id);
      const w = datesFor(u, order, now);
      return {
        id: u.id,
        position: u.position,
        held: u.stockAccountId && slot ? { id: u.stockAccountId, label: assignedLabel(slot) } : null,
        replacement: Boolean(u.replacesId),
        warranty: w.startsAt && w.endsAt ? `Warranty ${formatDate(w.startsAt)} to ${formatDate(w.endsAt)}${w.fromOriginal ? ", kept from the original account" : ", if delivered today"}` : "14-day warranty",
      };
    });
  const to = recipientOf(order.email);
  const rows: DeliveryRow[] = deliveries.map((d) => {
    const l = d.links[0];
    const age = now.getTime() - l.lastTriedAt.getTime();
    return {
      id: d.id,
      state: d.state as DeliveryRow["state"],
      mail: { purpose: l.purpose as "first" | "reissue", state: l.sendState as DeliveryRow["mail"]["state"], slow: age >= SETTLE_MS, retryable: now.getTime() - l.createdAt.getTime() <= SAME_EMAIL_MS, tried: at(l.lastTriedAt) },
      link: l.revokedAt ? "ended" : l.expiresAt <= now ? "expired" : "live",
      to: d.recipientEmail,
      units: `${d.units.length} ${accountsWord(d.units.length)} (${d.units.map((u) => `account ${u.position}`).join(", ")})`,
      handover: formatDate(d.handoverAt),
      arrival: l.arrival ? { state: l.arrival as NonNullable<DeliveryRow["arrival"]>["state"], at: l.arrivalAt ? at(l.arrivalAt) : null } : null,
      opened: d.firstOpenedAt ? at(d.firstOpenedAt) : null,
      expires: formatDate(l.expiresAt),
      problem: problem(l.error),
    };
  });
  return {
    orderId: order.id,
    orderCode: order.orderCode,
    product: order.product,
    quantity: all.filter((u) => u.status !== "replaced").length,
    recipient: to.ok ? to.email : null,
    recipientProblem: to.ok ? null : to.error,
    units,
    options: stockOptionLabels(stock.filter((s) => s.productId === order.productId)),
    deliveries: rows,
  };
}
