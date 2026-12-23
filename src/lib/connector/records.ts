import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { basisNote, overviewMoney } from "@/lib/admin/dashboard";
import { addDays, shopDays } from "@/lib/admin/metrics-range";
import { GROUP_LABEL, TYPE_LABEL, allOrderRows, type OrderRow, type OrderType } from "@/lib/admin/orders-view";
import type { Database } from "@/lib/db";
import { accountSlots, bulkSales, deliverables, manualOrders, orders, partnerPricingRules, partners, products, stockAccounts, stockThresholds, suppliers, users, warrantyClaims } from "@/lib/db/schema";
import { datedOrderProfit, profitStatus, type OrderProfit } from "@/lib/finance/profit";
import { excludedUserIds, newOrders, orderReconciliation } from "@/lib/finance/reports";
import { fulfillmentView } from "@/lib/fulfillment/view";
import { formatMoney } from "@/lib/format";
import { accountWarranty, perAccountWarranty } from "@/lib/inventory/slots";
import { shopDateString, shopToday } from "@/lib/orders/status";
import { partnerAttribution } from "@/lib/partners/attribution";
import { CHANNEL_LABEL, KNOWN_BY_LABEL, PLATFORM_LABEL } from "@/lib/sources/constants";
import { getSource, toDraft, type SaleRef } from "@/lib/sources/store";
import { ConnectorError } from "./kit";
import { day, limit, read, type Tool } from "./tool";

/**
 * The reports group: reads only. Every figure comes from the same functions
 * as the admin pages. Answers are built field by field, because the rows
 * behind them also hold emails, private pay links, notes and buyer messages,
 * and none of those may leave.
 */

const NO_NAME = "No name on record";
const usd = formatMoney;

/** "site:<id>", "bulk:<id>" or "manual:<id>": the id every tool in these groups uses for one sale. */
export function parseSaleId(s: string): SaleRef {
  const [kind, key] = [s.slice(0, s.indexOf(":")), s.slice(s.indexOf(":") + 1)];
  if (!key || (kind !== "site" && kind !== "bulk" && kind !== "manual")) throw new ConnectorError("That sale id is not right. Use list_sales to get it.");
  return { kind: kind === "site" ? "order" : kind, id: key };
}
export const saleId = z.string().trim().min(3).max(80).describe("The sale_id from list_sales.");

type Safe = Omit<OrderRow, "who" | "payToken" | "href" | "userId"> & { customer: string; userId: string | null };
/** The Orders list without anything private. The page falls back to a buyer's email when there is no name; this never does. */
async function safeRows(db: Database, now: Date): Promise<Safe[]> {
  const rows = await allOrderRows(db, now);
  const buyers = [...new Set(rows.flatMap((r) => r.userId ?? []))];
  const names = new Map(buyers.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, buyers))).map((u) => [u.id, cleanName(u.name)]) : []);
  return rows.map((r) => ({
    key: r.key,
    id: r.id,
    type: r.type,
    ref: r.ref,
    at: r.at,
    accounts: r.accounts,
    amountCents: r.amountCents,
    group: r.group,
    status: r.status,
    outstanding: r.outstanding,
    expiresAt: r.expiresAt,
    partnerId: r.partnerId,
    source: r.source,
    userId: r.userId ?? null,
    customer: r.type === "site" ? (names.get(r.userId ?? "") ?? NO_NAME) : cleanName(r.who),
  }));
}
/** A name typed as an email or a phone number is contact data, so it stays out. */
export function cleanName(s: string | null | undefined): string {
  const t = (s ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 200);
  return !t || t.includes("@") || (t.match(/\d/g) ?? []).length >= 7 ? NO_NAME : t;
}

const money = (p: OrderProfit) => ({
  account_cost: usd(p.cogsCents),
  replacement_cost: usd(p.replacementCostCents + p.estimatedReplacementCents),
  refunded: usd(p.refundCents),
  commission: usd(p.commissionCents),
  contribution: usd(p.netContributionCents),
  ...(p.unresolvedCents ? { not_counted_as_profit: usd(p.unresolvedCents) } : {}),
  accuracy: profitStatus(p),
  exact: p.reconciled,
});

const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : null);
const MONTH = /^\d{4}-\d{2}/;
const nextMonth = (d: string) => {
  const [y, m] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};

/** The days asked for, cut into whole New York days or calendar months. */
function buckets(from: string, to: string, by: "total" | "day" | "month"): { label: string; first: string; last: string }[] {
  if (by === "total") return [{ label: `${from} to ${to}`, first: from, last: to }];
  const out: { label: string; first: string; last: string }[] = [];
  for (let first = from; first <= to; ) {
    const end = by === "day" ? first : addDays(nextMonth(first), -1);
    const last = end < to ? end : to;
    out.push({ label: by === "day" ? first : first.match(MONTH)![0], first, last });
    first = addDays(last, 1);
    if (out.length > 31) throw new ConnectorError("That is too many lines. Ask for at most 31 days, or split by month.");
  }
  return out;
}
const realDay = (d: string) => new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
function span(a: { from?: string; to?: string }, now: Date): { from: string; to: string } {
  const to = a.to ?? shopToday(now);
  const from = a.from ?? `${to.slice(0, 7)}-01`;
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)) || !realDay(from) || !realDay(to)) throw new ConnectorError("That is not a real date.");
  if (from > to) throw new ConnectorError("The first day is after the last day.");
  return { from, to };
}
const window = (a: { from?: string; to?: string }) => {
  if (!a.from && !a.to) return null;
  const s = span({ from: a.from ?? "2020-01-01", to: a.to }, new Date());
  return shopDays(s.from, s.to);
};
const has = (haystack: string, q: string | undefined) => !q || haystack.toLowerCase().includes(q.toLowerCase());
const search = z.string().trim().min(1).max(80).optional();

export const RECORD_TOOLS: Record<string, Tool> = {
  get_sales_report: read(
    "Revenue, contribution (profit after recorded costs), orders and accounts sold for a period, as the Overview shows them. Days are New York days. Without dates it is this month so far. Each line says whether the figures are exact or partly estimated.",
    z.strictObject({ from: day.optional(), to: day.optional(), split: z.enum(["total", "day", "month"]).default("total") }),
    async (db, a) => {
      const { from, to } = span(a, new Date());
      const lines = buckets(from, to, a.split);
      const all = await overviewMoney(db, lines.map((l) => shopDays(l.first, l.last)));
      return {
        currency: "USD",
        periods: lines.map((l, i) => {
          const p = all[i];
          const note = basisNote(p);
          return {
            period: l.label,
            revenue: usd(p.revenueCents),
            contribution: usd(p.contributionCents),
            contribution_percent_of_revenue: percent(p.contributionCents, p.revenueCents),
            // Sales from before December 17 only have a profit as it was typed, so their cost is not split out.
            newer_sales: { account_cost: usd(p.fresh.cogsCents), replacement_cost: usd(p.fresh.replacementCostCents + p.fresh.estimatedReplacementCents), refunded: usd(p.fresh.refundCents), commission: usd(p.fresh.commissionCents) },
            ...(p.hasLegacy ? { older_sales_profit_as_entered: usd(p.legacyProfitCents) } : {}),
            orders: p.orders.site + p.orders.manual + p.orders.bulk,
            site_orders: p.orders.site,
            manual_sales: p.orders.manual,
            bulk_orders: p.orders.bulk,
            accounts_sold: p.orders.accounts,
            exact: note.exact,
            accuracy: note.long,
          };
        }),
        left_out: "Card and processor fees and overhead are not recorded, so they are not taken off.",
      };
    },
  ),

  list_sales: read(
    "Every order in one list, newest first: site orders, partner payment links, bulk orders and manual sales. Customer or partner name, order code, accounts, amount, status, accounts still to deliver, and profit where it is known. Search looks at names and order codes only.",
    z.strictObject({ type: z.enum(["site", "link", "bulk", "manual"]).optional(), status: z.enum(["paid", "unpaid", "review", "closed", "to_deliver"]).optional(), search, from: day.optional(), to: day.optional(), limit }),
    async (db, a) => {
      const w = window(a);
      const rows = (await safeRows(db, new Date())).filter(
        (r) =>
          (!a.type || r.type === a.type) &&
          (!a.status || (a.status === "to_deliver" ? (r.outstanding ?? 0) > 0 : r.group === a.status)) &&
          (!w || (r.at >= w.from && r.at < w.to)) &&
          has(`${r.customer} ${r.ref}`, a.search),
      );
      const shown = rows.slice(0, a.limit);
      const known = new Map((await orderReconciliation(db, 5000)).map((r) => [`${r.kind === "retail" ? "site" : r.kind}:${r.id}`, r]));
      return {
        total: rows.length,
        sales: shown.map((r) => {
          const k = known.get(r.key);
          const old = k ? (k.legacyMarginCents ?? k.typedProfitCents) : null;
          return {
            sale_id: r.key,
            kind: TYPE_LABEL[r.type as OrderType],
            order_code: r.ref || null,
            customer: r.customer,
            date: shopDateString(r.at),
            accounts: r.accounts,
            amount: usd(r.amountCents),
            status: GROUP_LABEL[r.group] === r.status ? r.status : `${GROUP_LABEL[r.group]}: ${r.status}`,
            accounts_to_deliver: r.outstanding,
            ...(r.expiresAt && r.group === "unpaid" ? { link_ends_on: shopDateString(r.expiresAt) } : {}),
            profit: k?.profit ? money(k.profit) : old != null ? { contribution: usd(old), accuracy: "Older sale, as entered", exact: false } : null,
          };
        }),
      };
    },
  ),

  get_sale: read(
    "One sale in detail: its amount, profit, where it came from, and each account on it with cost, delivery day and the end of its warranty. Never a login.",
    z.strictObject({ sale_id: saleId }),
    async (db, a) => {
      const ref = parseSaleId(a.sale_id);
      const row = (await safeRows(db, new Date())).find((r) => r.key === a.sale_id);
      if (!row) throw new ConnectorError("Sale not found. Use list_sales to get its id.");
      const [src, fin, accounts] = await Promise.all([getSource(db, ref), profitOf(db, ref), accountsOf(db, ref)]);
      const d = src ? toDraft(src) : null;
      return {
        sale_id: row.key,
        kind: TYPE_LABEL[row.type],
        order_code: row.ref || null,
        customer: row.customer,
        date: shopDateString(row.at),
        amount: usd(row.amountCents),
        status: row.status,
        accounts_to_deliver: row.outstanding,
        profit: fin,
        source: d ? { channel: CHANNEL_LABEL[d.channel], platform: d.platform ? PLATFORM_LABEL[d.platform] : null, tracked_link: d.tag, known_by: KNOWN_BY_LABEL[d.knownBy] } : "Not recorded",
        accounts,
      };
    },
  ),

  get_waiting_orders: read(
    "Paid orders that still need accounts, oldest payment first, with what each one is waiting for, what the stock covers, and purchase orders still due. It plans only and reserves nothing.",
    z.strictObject({}),
    async (db) => {
      const now = new Date();
      const [v, rows] = await Promise.all([fulfillmentView(db, now), safeRows(db, now)]);
      const by = new Map(rows.map((r) => [r.key, r]));
      const STATE = {
        hand_over: "Account assigned, hand it over",
        ready: "Stock is ready",
        part: "Stock covers part of it",
        short: "Not enough stock",
        choose: "No product on record, so stock cannot be matched",
      } as const;
      return {
        accounts_waiting: v.plan.waiting,
        covered_by_stock: v.plan.canGo + v.plan.held,
        accounts_missing: v.plan.missing,
        on_order_with_suppliers: v.onOrder,
        stock_waiting_for_a_check: v.toCheck,
        orders: v.plan.lines.map((l) => ({
          sale_id: l.key,
          order_code: by.get(l.key)?.ref || null,
          customer: by.get(l.key)?.customer ?? NO_NAME,
          paid_on: shopDateString(l.paidAt),
          product: l.productId ? (v.names[l.productId] ?? null) : null,
          accounts_waiting: l.waiting,
          already_assigned: l.held,
          from_stock: l.fromStock,
          missing: l.missing,
          waiting_for: STATE[l.state],
        })),
        purchase_orders_due: v.suppliers.map((s) => ({ order: s.ref, supplier: s.supplier, units_due: s.due, expected_on: s.expectedOn, late: s.late })),
      };
    },
  ),

  get_stock: read(
    "Accounts in stock per product: ready, assigned and not handed over, waiting for your check, rejected, and the low stock alert level.",
    z.strictObject({}),
    async (db) => {
      const [prods, counts, held, levels] = await Promise.all([
        db.select({ id: products.id, name: products.name }).from(products).orderBy(asc(products.sort)),
        db.select({ product: stockAccounts.productId, status: stockAccounts.reviewStatus, used: stockAccounts.used, n: count() }).from(stockAccounts).groupBy(stockAccounts.productId, stockAccounts.reviewStatus, stockAccounts.used),
        db
          .select({ product: stockAccounts.productId, n: count() })
          .from(accountSlots)
          .innerJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
          .leftJoin(deliverables, eq(deliverables.id, accountSlots.deliverableId))
          .where(sql`coalesce(${accountSlots.deliveredAt}, ${deliverables.deliveredAt}) is null`)
          .groupBy(stockAccounts.productId),
        db.select({ product: stockThresholds.productId, level: stockThresholds.minReady }).from(stockThresholds),
      ]);
      const n = (product: string, status: string, used: boolean) => Number(counts.find((c) => c.product === product && c.status === status && c.used === used)?.n ?? 0);
      return {
        products: prods.map((p) => {
          const ready = n(p.id, "approved", false);
          const level = levels.find((l) => l.product === p.id)?.level ?? 0;
          return {
            product_id: p.id,
            product: p.name,
            ready,
            assigned_not_handed_over: Number(held.find((h) => h.product === p.id)?.n ?? 0),
            waiting_for_check: n(p.id, "pending", false),
            older_not_checked: n(p.id, "legacy_unverified", false),
            rejected: n(p.id, "rejected", false),
            alert_below: level || null,
            low: level > 0 && ready < level,
          };
        }),
      };
    },
  ),

  list_stock_to_check: read(
    "Accounts in stock that you have not used yet, with their state and which of your four checks are done. Nothing about the account itself. Approving stays in the shop admin.",
    z.strictObject({ state: z.enum(["waiting", "older", "approved"]).default("waiting"), limit }),
    async (db, a) => {
      const status = a.state === "waiting" ? "pending" : a.state === "older" ? "legacy_unverified" : "approved";
      const where = and(eq(stockAccounts.reviewStatus, status), eq(stockAccounts.used, false));
      const [rows, [{ n }]] = await Promise.all([
        db
          .select({ id: stockAccounts.id, at: stockAccounts.createdAt, supplier: suppliers.name, product: products.name, access: stockAccounts.checkAccessVerified, shop: stockAccounts.checkShopEligible, inbox: stockAccounts.checkInboxPrivacy, device: stockAccounts.checkDevice })
          .from(stockAccounts)
          .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
          .innerJoin(products, eq(products.id, stockAccounts.productId))
          .where(where)
          .orderBy(asc(stockAccounts.createdAt), asc(stockAccounts.id))
          .limit(a.limit),
        db.select({ n: count() }).from(stockAccounts).where(where),
      ]);
      return {
        total: Number(n),
        accounts: rows.map((r) => ({ stock_account_id: r.id, supplier: r.supplier, product: r.product, added_on: shopDateString(r.at), checks: { sign_in_works: r.access, shop_eligible: r.shop, inbox_private: r.inbox, device_safe: r.device } })),
      };
    },
  ),

  list_claims: read(
    "Warranty claims, newest first: order code, customer name, state, and whether that account's warranty is still running or it was already replaced. What the buyer wrote is not shown.",
    z.strictObject({ state: z.enum(["open", "in_review", "resolved", "all"]).default("all"), limit }),
    async (db, a) => {
      const where =
        a.state === "all" ? undefined : a.state === "resolved" ? inArray(warrantyClaims.status, ["replaced", "refunded", "denied"]) : eq(warrantyClaims.status, a.state);
      const [rows, [{ n }]] = await Promise.all([
        db
          .select({ id: warrantyClaims.id, at: warrantyClaims.createdAt, status: warrantyClaims.status, resolvedAt: warrantyClaims.resolvedAt, order: orders.orderCode, orderId: orders.id, orderAt: orders.createdAt, orderDelivered: orders.deliveredAt, name: users.name, deliverable: warrantyClaims.deliverableId, delivered: deliverables.deliveredAt, replaces: deliverables.replacesDeliverableId })
          .from(warrantyClaims)
          .innerJoin(orders, eq(orders.id, warrantyClaims.orderId))
          .innerJoin(users, eq(users.id, warrantyClaims.userId))
          .innerJoin(deliverables, eq(deliverables.id, warrantyClaims.deliverableId))
          .where(where)
          .orderBy(desc(warrantyClaims.createdAt), desc(warrantyClaims.id))
          .limit(a.limit),
        db.select({ n: count() }).from(warrantyClaims).where(where),
      ]);
      const ids = rows.map((r) => r.deliverable);
      const parents = rows.flatMap((r) => r.replaces ?? []);
      const [replaced, originals] = await Promise.all([
        ids.length ? db.select({ of: deliverables.replacesDeliverableId }).from(deliverables).where(inArray(deliverables.replacesDeliverableId, ids)) : [],
        parents.length ? db.select({ id: deliverables.id, at: deliverables.deliveredAt }).from(deliverables).where(inArray(deliverables.id, parents)) : [],
      ]);
      return {
        total: Number(n),
        claims: rows.map((r) => ({
          claim_id: r.id,
          sale_id: `site:${r.orderId}`,
          order_code: r.order,
          customer: cleanName(r.name),
          opened_on: shopDateString(r.at),
          state: r.status.replace("_", " "),
          resolved_on: r.resolvedAt ? shopDateString(r.resolvedAt) : null,
          warranty_ends: warrantyText(accountWarranty({ perAccount: perAccountWarranty(r.orderAt), deliveredAt: r.delivered, originalDeliveredAt: originals.find((o) => o.id === r.replaces)?.at, isReplacement: r.replaces !== null, orderDeliveredAt: r.orderDelivered, kind: "retail" })),
          already_replaced: replaced.some((x) => x.of === r.deliverable),
          is_a_replacement: r.replaces !== null,
        })),
      };
    },
  ),

  list_partners: read(
    "Partner businesses: what each one bought wholesale, what its referrals bought, what is unpaid or still to deliver, and its prices.",
    z.strictObject({ search }),
    async (db, a) => {
      const rows = (await db.select({ id: partners.id, name: partners.businessName, status: partners.status }).from(partners).orderBy(asc(partners.businessName))).filter((p) => has(p.name, a.search));
      if (!rows.length) return { partners: [] };
      const ids = rows.map((p) => p.id);
      const [totals, prices] = await Promise.all([
        partnerAttribution(db, ids),
        db
          .select({ partner: partnerPricingRules.partnerId, product: products.name, from: partnerPricingRules.minQty, cents: partnerPricingRules.unitPriceCents })
          .from(partnerPricingRules)
          .innerJoin(products, eq(products.id, partnerPricingRules.productId))
          .where(inArray(partnerPricingRules.partnerId, ids))
          .orderBy(asc(products.sort), asc(partnerPricingRules.minQty)),
      ]);
      const b = (x: { orders: number; accounts: number; cents: number }) => ({ orders: x.orders, accounts: x.accounts, amount: usd(x.cents) });
      return {
        partners: rows.map((p) => {
          const t = totals.get(p.id);
          return {
            partner_id: p.id,
            business: cleanName(p.name),
            state: p.status,
            ...(t ? { wholesale_paid: b(t.wholesale.paid), wholesale_unpaid: b(t.wholesale.unpaid), accounts_to_deliver: t.wholesale.toDeliver, referred_paid: b(t.referred.paid) } : {}),
            prices: prices.filter((x) => x.partner === p.id).map((x) => ({ product: x.product, from_quantity: x.from, price_each: usd(x.cents) })),
          };
        }),
      };
    },
  ),

  list_customers: read(
    "Buyers of paid site orders: name, number of orders, accounts, total spent, first and last order. No email, phone or address. Search looks at names only.",
    z.strictObject({ search, limit }),
    async (db, a) => {
      const skip = new Set(await excludedUserIds(db));
      const by = new Map<string, { name: string; orders: number; accounts: number; cents: number; first: Date; last: Date; codes: string[] }>();
      for (const r of await safeRows(db, new Date())) {
        if (r.type !== "site" || r.group !== "paid" || !r.userId || skip.has(r.userId)) continue;
        const c = by.get(r.userId) ?? { name: r.customer, orders: 0, accounts: 0, cents: 0, first: r.at, last: r.at, codes: [] };
        by.set(r.userId, { ...c, orders: c.orders + 1, accounts: c.accounts + (r.accounts ?? 0), cents: c.cents + r.amountCents, first: r.at < c.first ? r.at : c.first, last: r.at > c.last ? r.at : c.last, codes: [...c.codes, r.ref].slice(0, 10) });
      }
      const rows = [...by.values()].filter((c) => has(c.name, a.search)).sort((x, y) => y.cents - x.cents || x.first.getTime() - y.first.getTime());
      return {
        total: rows.length,
        customers: rows.slice(0, a.limit).map((c) => ({ name: c.name, orders: c.orders, accounts: c.accounts, spent: usd(c.cents), first_order: shopDateString(c.first), last_order: shopDateString(c.last), order_codes: c.codes })),
      };
    },
  ),
};

function warrantyText(w: ReturnType<typeof accountWarranty>): string {
  if (!w.tracked) return "Not tracked on this sale";
  return w.endsAt ? shopDateString(w.endsAt) : "Starts when it is delivered";
}

/** The same profit the order's own page shows. Older sales keep the figure as it was entered. */
export async function profitOf(db: Database, ref: SaleRef) {
  const fresh = (await newOrders(db)).find((o) => o.id === ref.id);
  if (fresh) return money(datedOrderProfit(fresh));
  const old = (await orderReconciliation(db, 5000)).find((o) => o.id === ref.id);
  const cents = old ? (old.legacyMarginCents ?? old.typedProfitCents) : null;
  return cents == null ? null : { contribution: usd(cents), accuracy: "Older sale, as entered", exact: false };
}

/** Each account on a sale. account_id is what the delivery and cost tools take. */
export async function accountsOf(db: Database, ref: SaleRef) {
  if (ref.kind === "order") {
    const [o] = await db.select({ at: orders.createdAt, delivered: orders.deliveredAt }).from(orders).where(eq(orders.id, ref.id));
    const rows = await db
      .select({ id: deliverables.id, status: deliverables.status, cost: deliverables.costCents, delivered: deliverables.deliveredAt, replaces: deliverables.replacesDeliverableId, stock: accountSlots.stockAccountId })
      .from(deliverables)
      .leftJoin(accountSlots, eq(accountSlots.deliverableId, deliverables.id))
      .where(eq(deliverables.orderId, ref.id))
      .orderBy(asc(deliverables.createdAt), asc(deliverables.id));
    return rows.map((r, i) => ({
      account_id: `d:${r.id}`,
      number: i + 1,
      stock_assigned: r.stock !== null,
      cost: r.cost === null ? null : usd(r.cost),
      delivered_on: r.delivered ? shopDateString(r.delivered) : null,
      state: r.status,
      is_a_replacement: r.replaces !== null,
      warranty_ends: warrantyText(accountWarranty({ perAccount: perAccountWarranty(o.at), deliveredAt: r.delivered, originalDeliveredAt: rows.find((x) => x.id === r.replaces)?.delivered, isReplacement: r.replaces !== null, orderDeliveredAt: o.delivered, kind: "retail" })),
    }));
  }
  const [parent] =
    ref.kind === "bulk"
      ? await db.select({ at: bulkSales.createdAt }).from(bulkSales).where(eq(bulkSales.id, ref.id))
      : await db.select({ at: manualOrders.createdAt }).from(manualOrders).where(eq(manualOrders.id, ref.id));
  const rows = await db
    .select({ id: accountSlots.id, position: accountSlots.position, stock: accountSlots.stockAccountId, cost: accountSlots.unitCostCents, delivered: accountSlots.deliveredAt, replaces: accountSlots.replacesSlotId })
    .from(accountSlots)
    .where(eq(ref.kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId, ref.id))
    .orderBy(asc(accountSlots.position));
  return rows.map((r) => ({
    account_id: `s:${r.id}`,
    number: r.position,
    stock_assigned: r.stock !== null,
    cost: r.cost === null ? null : usd(r.cost),
    delivered_on: r.delivered ? shopDateString(r.delivered) : null,
    state: rows.some((x) => x.replaces === r.id) ? "replaced" : r.delivered ? "delivered" : r.stock ? "assigned" : "waiting",
    is_a_replacement: r.replaces !== null,
    warranty_ends: warrantyText(accountWarranty({ perAccount: perAccountWarranty(parent.at), deliveredAt: r.delivered, originalDeliveredAt: rows.find((x) => x.id === r.replaces)?.delivered, isReplacement: r.replaces !== null, kind: ref.kind as "bulk" | "manual" })),
  }));
}
