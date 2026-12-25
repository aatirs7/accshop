import { and, count, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountSlots,
  affiliateCommissions,
  bulkInquiries,
  deliverables,
  orders,
  partnerApplications,
  stockAccounts,
  supportDrafts,
  supportTickets,
  users,
  warrantyClaims,
} from "@/lib/db/schema";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";
import { legacyTotals } from "@/lib/db/queries/reporting";
import { NEW_ORDERS_FROM, financeTotals, lowStock, newOrders, supplierFinance } from "@/lib/finance/reports";
import { overviewProfit, sumProfit, type DateWindow, type OverviewProfit } from "@/lib/finance/profit";
import { availableStock } from "@/lib/inventory/store";
import { suspectedDuplicateReplacements } from "@/lib/inventory/slots";
import { listPurchaseOrders, unlinkedCounts } from "@/lib/purchasing/store";
import { parseMetricsRange } from "@/lib/admin/metrics-range";
import { shopToday } from "@/lib/orders/status";
import { formatDate, formatMoney } from "@/lib/format";
import { allOrderRows, countRows, lateness, type OrderRow } from "@/lib/admin/orders-view";
import { getDelivery } from "@/lib/delivery-window";
import { notArchived } from "@/lib/inquiries/archive";

/**
 * Read model for the Overview. It works nothing out itself: money comes
 * from the same calculation the Overview always used (older sales as
 * entered plus the shared calculation for newer orders), supplier money
 * from Supplier finance, and order counts from the unified Orders list.
 * Nothing here writes.
 */

/** Revenue and profit for each window, exactly as the Overview adds them up. */
export async function overviewMoney(db: Database, windows: DateWindow[]): Promise<OverviewProfit[]> {
  return (await overviewParts(db, windows)).totals;
}

/** The same totals with the two parts they were added up from, so a split can use the very same orders. */
export async function overviewParts(db: Database, windows: DateWindow[]) {
  const fresh = await newOrders(db);
  const legacy = await Promise.all(windows.map((w) => legacyTotals({ from: w.from, to: w.to, createdBefore: NEW_ORDERS_FROM }, db)));
  return { fresh, legacy, totals: windows.map((w, i) => overviewProfit(legacy[i], sumProfit(fresh, w))) };
}

/** What a total is made of, in plain words, so an estimate is never read as exact. */
export function basisNote(p: Pick<OverviewProfit, "hasLegacy" | "fresh">): { short: string; long: string; exact: boolean } {
  const est = p.fresh.orders > 0 && p.fresh.estimated;
  if (p.fresh.unknownOrders > 0) {
    const n = p.fresh.unknownOrders;
    return {
      short: `Cost not known on ${n} ${n === 1 ? "order" : "orders"}`,
      long: `${formatMoney(p.fresh.unresolvedCents)} of revenue is left out of profit because its account cost isn't known yet.${p.hasLegacy ? " Includes older sales with the profit as you entered it." : ""}`,
      exact: false,
    };
  }
  if (p.hasLegacy && est) return { short: "Some costs estimated, older sales as entered", long: "Includes older sales with the profit as you entered it, and some account costs estimated.", exact: false };
  if (p.hasLegacy) return { short: "Older sales as entered", long: "Includes older sales with the profit as you entered it, not recalculated.", exact: false };
  if (est) return { short: "Some costs estimated", long: "Some accounts have no stock assigned yet, so their cost is estimated.", exact: false };
  if (p.fresh.orders > 0) return { short: "Costs confirmed", long: "Every cost is the actual cost of the account assigned.", exact: true };
  return { short: "No sales in this period", long: "No paid sales in this period.", exact: true };
}

export type QueueItem = {
  key: string;
  section: "money" | "fulfil" | "stock" | "decide";
  title: string;
  detail: string;
  count: number;
  href: string;
  tone: "warning" | "danger" | "info";
};

export type Dashboard = Awaited<ReturnType<typeof dashboardData>>;

export async function dashboardData(db: Database, now: Date = new Date()) {
  const today = shopToday(now);
  const demo = (await db.select({ id: users.id }).from(users).where(inArray(users.email, DEMO_EMAILS))).map((r) => r.id);
  const [rows, ready, toCheck, suppliers, pos, claims, drafts, escalated, commissions, apps, inquiries, dupes, low, loose, held, picked] = await Promise.all([
    allOrderRows(db, now),
    db.select({ n: count() }).from(stockAccounts).where(availableStock),
    db
      .select({ status: stockAccounts.reviewStatus, n: count() })
      .from(stockAccounts)
      .where(and(eq(stockAccounts.used, false), inArray(stockAccounts.reviewStatus, ["pending", "legacy_unverified"])))
      .groupBy(stockAccounts.reviewStatus),
    supplierFinance(db, now),
    listPurchaseOrders(db, { limit: 500 }),
    db
      .select({ n: count(), oldest: sql<Date | null>`min(${warrantyClaims.createdAt})` })
      .from(warrantyClaims)
      .innerJoin(orders, eq(orders.id, warrantyClaims.orderId))
      .where(inArray(warrantyClaims.status, ["open", "in_review"])),
    db
      .select({ ticketId: supportDrafts.ticketId, escalate: supportDrafts.escalate })
      .from(supportDrafts)
      .where(eq(supportDrafts.status, "pending")),
    db.select({ id: supportTickets.id }).from(supportTickets).where(eq(supportTickets.status, "escalated")),
    db
      .select({ status: affiliateCommissions.status, n: count(), cents: sql<number>`coalesce(sum(${affiliateCommissions.amountCents}),0)` })
      .from(affiliateCommissions)
      .where(inArray(affiliateCommissions.status, ["pending", "accrued", "approved"]))
      .groupBy(affiliateCommissions.status),
    db.select({ n: count() }).from(partnerApplications).where(inArray(partnerApplications.status, ["new", "in_review"])),
    db.select({ n: count() }).from(bulkInquiries).where(and(eq(bulkInquiries.status, "new"), notArchived)),
    suspectedDuplicateReplacements(db),
    lowStock(db),
    unlinkedCounts(db),
    db
      .select({ n: count() })
      .from(accountSlots)
      .where(and(inArray(accountSlots.kind, ["manual", "bulk"]), isNotNull(accountSlots.stockAccountId), isNull(accountSlots.deliveredAt))),
    db
      .select({ n: count() })
      .from(accountSlots)
      .innerJoin(deliverables, eq(deliverables.id, accountSlots.deliverableId))
      .innerJoin(orders, eq(orders.id, deliverables.orderId))
      .where(and(isNotNull(accountSlots.stockAccountId), isNull(deliverables.deliveredAt), eq(orders.paymentStatus, "paid"), demo.length ? notInArray(orders.userId, demo) : undefined)),
  ]);
  const appPayments = await db
    .select({ n: count() })
    .from(orders)
    .where(and(inArray(orders.paymentMethod, ["zelle", "paypal", "venmo", "cashapp"]), eq(orders.paymentStatus, "pending"), demo.length ? notInArray(orders.userId, demo) : undefined));

  const counts = countRows(rows);
  const linkRows = rows.filter((r) => r.type === "link");
  const unpaidLinks = linkRows.filter((r) => r.group === "unpaid");
  const linkReview = linkRows.filter((r) => r.group === "review");
  const outstanding = rows.filter((r) => r.outstanding && r.outstanding > 0);
  const wholesaleOutstanding = outstanding.filter((r) => r.type !== "site");
  const retailOutstanding = outstanding.filter((r) => r.type === "site");
  const { late, pastTarget } = lateness(rows, (await getDelivery(db)).targetMaxHours, now);
  const sum = (list: OrderRow[]) => list.reduce((t, r) => t + (r.outstanding ?? 0), 0);

  const fin = financeTotals(suppliers);
  const overdue = pos.filter((p) => isOverdue(p, today)).sort((a, b) => (a.po.expectedOn ?? "").localeCompare(b.po.expectedOn ?? ""));
  // An account in stock while its supplier still "owes" one: most likely the delivery was never written on the order.
  const unwritten = pos
    .filter((p) => !p.po.isTest && (p.status === "ordered" || p.status === "partial") && p.figures.unitsOwed > 0 && (loose.get(p.po.supplierId) ?? 0) > 0)
    .sort((a, b) => a.po.createdAt.getTime() - b.po.createdAt.getTime());
  const unwrittenUnits = [...new Set(unwritten.map((p) => p.po.supplierId))].reduce(
    (t, id) => t + Math.min(loose.get(id) ?? 0, unwritten.filter((p) => p.po.supplierId === id).reduce((u, p) => u + p.figures.unitsOwed, 0)),
    0,
  );
  const pendingCheck = Number(toCheck.find((r) => r.status === "pending")?.n ?? 0);
  const olderUnchecked = Number(toCheck.find((r) => r.status === "legacy_unverified")?.n ?? 0);
  const escalatedTickets = new Set([...escalated.map((t) => t.id), ...drafts.filter((d) => d.escalate).map((d) => d.ticketId)]);
  const repliesToApprove = drafts.filter((d) => !d.escalate).length;
  const toApprove = commissions.filter((c) => c.status === "pending" || c.status === "accrued");
  const approvedUnpaid = commissions.filter((c) => c.status === "approved");
  const nSum = (l: typeof commissions) => l.reduce((t, c) => t + Number(c.n), 0);
  const cSum = (l: typeof commissions) => l.reduce((t, c) => t + Number(c.cents), 0);

  const position = {
    readyStock: Number(ready[0]?.n ?? 0),
    stillToDeliver: counts.outstandingUnits,
    stillToDeliverOrders: counts.outstandingOrders,
    unpaidLinks: unpaidLinks.length,
    unpaidLinksCents: unpaidLinks.reduce((t, r) => t + r.amountCents, 0),
    supplierPayableCents: fin.payableCents,
    supplierUnitsOwed: fin.unitsOwed,
    /** Paid ahead to suppliers and not covered by accounts yet. */
    supplierAdvanceCents: fin.advanceOutstandingCents,
    /** On a manual or wholesale order, not handed over yet. */
    heldForOrders: Number(held[0]?.n ?? 0),
    /** The same, with paid site orders. These no longer count as ready stock. */
    assignedUndelivered: Number(held[0]?.n ?? 0) + Number(picked[0]?.n ?? 0),
    pendingCheck,
    olderUnchecked,
  };

  const queue: QueueItem[] = [];
  const add = (q: QueueItem) => q.count > 0 && queue.push(q);
  add({ key: "link-review", section: "money", title: "Link payments that need a look", detail: "Wrong amount, late or second payment. Not counted until you decide.", count: linkReview.length, href: "/admin/orders?type=link&status=review", tone: "danger" });
  add({ key: "app-payments", section: "money", title: "App payments to confirm", detail: "PayPal, Venmo, Cash App or Zelle", count: Number(appPayments[0]?.n ?? 0), href: "/admin/orders?view=queue", tone: "warning" });
  add({ key: "unpaid-links", section: "money", title: "Unpaid payment links", detail: `${formatMoney(position.unpaidLinksCents)} waiting, not counted in revenue`, count: unpaidLinks.length, href: "/admin/orders?type=link&status=unpaid", tone: "info" });
  const oneOrMore = (l: OrderRow[]) => (l.length === 1 ? l[0].href : "/admin/orders?type=site&status=outstanding");
  add({ key: "late", section: "fulfil", title: "Late: past the delivery time the buyer was given", detail: late.map((r) => r.ref).slice(0, 3).join(", "), count: late.length, href: oneOrMore(late), tone: "danger" });
  add({ key: "past-target", section: "fulfil", title: "Past the usual target, not late yet", detail: pastTarget.map((r) => r.ref).slice(0, 3).join(", "), count: pastTarget.length, href: oneOrMore(pastTarget), tone: "warning" });
  add({ key: "wholesale-owed", section: "fulfil", title: "Paid wholesale and manual orders with accounts to deliver", detail: `${sum(wholesaleOutstanding)} accounts`, count: wholesaleOutstanding.length, href: "/admin/orders?status=outstanding", tone: "warning" });
  add({ key: "retail-owed", section: "fulfil", title: "Paid site orders not delivered", detail: `${sum(retailOutstanding)} accounts`, count: retailOutstanding.length, href: "/admin/orders?type=site&status=outstanding", tone: "warning" });
  add({ key: "stock-check", section: "stock", title: "Stock waiting for a check", detail: olderUnchecked ? `plus ${olderUnchecked} older, not checked` : "new from suppliers", count: pendingCheck, href: "/admin/inventory?status=pending", tone: "warning" });
  if (!pendingCheck) add({ key: "stock-older", section: "stock", title: "Older stock, not checked", detail: "does not count as ready until approved", count: olderUnchecked, href: "/admin/inventory?status=legacy_unverified", tone: "info" });
  add({ key: "overdue-po", section: "stock", title: "Supplier deliveries overdue", detail: overdue.map((p) => `${p.po.reference}, ${p.figures.unitsOwed} owed, due ${formatDate(new Date(`${p.po.expectedOn}T12:00:00Z`))}`).slice(0, 2).join("; "), count: overdue.length, href: overdue.length === 1 ? `/admin/purchasing/${overdue[0].po.id}` : "/admin/purchasing", tone: "danger" });
  add({ key: "unlinked-stock", section: "stock", title: "Accounts in stock that are on no delivery", detail: `still owed on ${unwritten.map((p) => p.po.reference).slice(0, 3).join(", ")}${unwritten.length > 3 ? ` and ${unwritten.length - 3} more` : ""}. Record the delivery there.`, count: unwrittenUnits, href: unwritten.length === 1 ? `/admin/purchasing/${unwritten[0].po.id}` : "/admin/purchasing", tone: "warning" });
  for (const a of low.alerts) add({ key: `low-${a.productId}`, section: "stock", title: `Low stock: ${a.name}`, detail: `${a.ready} ready, alert below ${a.minReady}`, count: 1, href: "/admin/inventory", tone: "warning" });
  add({ key: "claims", section: "decide", title: "Warranty claims", detail: "open or in review", count: Number(claims[0]?.n ?? 0), href: "/admin/claims", tone: "danger" });
  add({ key: "support", section: "decide", title: "Support tickets that need you", detail: "escalated by the bot", count: escalatedTickets.size, href: "/admin/support", tone: "danger" });
  add({ key: "bot-replies", section: "decide", title: "Bot replies to approve", detail: "drafts waiting", count: repliesToApprove, href: "/admin/support", tone: "info" });
  add({ key: "dupes", section: "decide", title: "Possible double counted replacements", detail: "check and keep or remove", count: dupes.length, href: "/admin/records#replacement", tone: "warning" });
  add({ key: "commissions", section: "decide", title: "Affiliate commissions to approve", detail: formatMoney(cSum(toApprove)), count: nSum(toApprove), href: "/admin/affiliates", tone: "info" });
  add({ key: "commissions-pay", section: "decide", title: "Approved commissions not paid yet", detail: formatMoney(cSum(approvedUnpaid)), count: nSum(approvedUnpaid), href: "/admin/affiliates", tone: "info" });
  add({ key: "apps", section: "decide", title: "New partner applications and inquiries", detail: "", count: Number(apps[0]?.n ?? 0) + Number(inquiries[0]?.n ?? 0), href: Number(apps[0]?.n ?? 0) ? "/admin/applications" : "/admin/inquiries", tone: "info" });

  return { position, queue, counts, lowStockAlerts: low.alerts };
}

/** An open purchase order past its expected day with accounts still owed. */
export function isOverdue(p: { po: { isTest: boolean; expectedOn: string | null }; status: string; figures: { unitsOwed: number } }, today: string): boolean {
  return !p.po.isTest && (p.status === "ordered" || p.status === "partial") && p.po.expectedOn != null && p.po.expectedOn < today && p.figures.unitsOwed > 0;
}

/** A week of sales at the pace of the last 30 days, as a suggestion for the low stock level. Null without sales. */
export async function suggestedLevel(db: Database, now: Date = new Date()): Promise<{ accounts: number; level: number } | null> {
  const { from, to } = parseMetricsRange({ range: "30d" }, now);
  const [{ orders: sold }] = await overviewMoney(db, [{ from, to }]);
  return sold.accounts > 0 ? { accounts: sold.accounts, level: Math.ceil((sold.accounts * 7) / 30) } : null;
}
