import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { bulkPaymentLinks, bulkSales, commissions, manualOrders, orders, partners, users } from "@/lib/db/schema";
import { allOrderRows, type OrderRow } from "@/lib/admin/orders-view";
import { excludedUserIds } from "@/lib/finance/reports";

/**
 * What each partner organisation bought and referred, read from the
 * canonical Orders rows. Read only: nothing here writes, and no revenue
 * figure anywhere else is touched. An order counts for a partner only when
 * the partner id is stored on the order itself (a payment link, or a site
 * order attributed at checkout); names and emails are never matched.
 *
 * - Wholesale purchases: payment link orders, plus site orders the partner
 *   bought from their own login (source "partner", or any site order whose
 *   buyer is the partner's own user id, e.g. one that also used an
 *   affiliate code and so was saved as a referral).
 * - Referred retail sales: site orders someone else bought through the
 *   partner's code or link (source "referral"). Kept apart from purchases.
 * - Paid means the Orders list says Paid. Unpaid, expired, cancelled and
 *   anything needing a look are shown apart and never in paid figures.
 * - Refunds follow the accounting: a refunded order adds nothing to paid
 *   figures (legacy totals count paid only; newer orders net the refund to
 *   zero). Refunds are listed on their own line.
 * - Site orders from demo and test buyers are left out, as in revenue.
 */

export type Bucket = { orders: number; accounts: number; cents: number };
const empty = (): Bucket => ({ orders: 0, accounts: 0, cents: 0 });
const add = (b: Bucket, r: OrderRow) => {
  b.orders += 1;
  b.accounts += r.accounts ?? 0;
  b.cents += r.amountCents;
};

export type PartnerAttribution = {
  partnerId: string;
  wholesale: {
    paid: Bucket;
    /** Of paid: payment link orders and site orders at partner prices. */
    paidLinks: Bucket;
    paidSite: Bucket;
    /** Accounts paid for and not delivered yet (includes paid orders under review). */
    toDeliver: number;
    toDeliverOrders: number;
    unpaid: Bucket;
    review: Bucket;
    /** Expired and cancelled links. */
    closed: Bucket;
    refunded: Bucket;
  };
  referred: { paid: Bucket; refunded: Bucket; review: Bucket };
  commission: { owedCents: number; paidOutCents: number };
};

function blank(partnerId: string): PartnerAttribution {
  return {
    partnerId,
    wholesale: { paid: empty(), paidLinks: empty(), paidSite: empty(), toDeliver: 0, toDeliverOrders: 0, unpaid: empty(), review: empty(), closed: empty(), refunded: empty() },
    referred: { paid: empty(), refunded: empty(), review: empty() },
    commission: { owedCents: 0, paidOutCents: 0 },
  };
}

/**
 * Which side of the partner a row belongs to, or null when it is not
 * attributed. `partnerUserId` is the partner's own login, if it has one.
 */
export function attributionKind(r: OrderRow, partnerUserId?: string | null): "wholesale" | "referred" | null {
  if (!r.partnerId) return null;
  if (r.type === "link") return "wholesale";
  if (r.type === "site") {
    if (r.source === "partner") return "wholesale";
    if (partnerUserId && r.userId === partnerUserId) return "wholesale";
    if (r.source === "referral") return "referred";
  }
  return null;
}

/** Pure: totals per partner from Orders rows. Exported for tests and the reconciliation script. */
export function attributeRows(
  rows: OrderRow[],
  excludedBuyers: Set<string>,
  partnerIds?: string[],
  partnerUsers: Map<string, string | null> = new Map(),
): Map<string, PartnerAttribution> {
  const out = new Map<string, PartnerAttribution>();
  for (const id of partnerIds ?? []) out.set(id, blank(id));
  for (const r of rows) {
    const kind = attributionKind(r, r.partnerId ? partnerUsers.get(r.partnerId) : null);
    if (!kind || !r.partnerId) continue;
    if (r.type === "site" && r.userId && excludedBuyers.has(r.userId)) continue;
    if (partnerIds && !out.has(r.partnerId)) continue;
    const p = out.get(r.partnerId) ?? blank(r.partnerId);
    out.set(r.partnerId, p);
    const refunded = r.type === "site" && r.status === "Refunded";
    if (kind === "wholesale") {
      const w = p.wholesale;
      if (r.group === "paid") {
        add(w.paid, r);
        add(r.type === "link" ? w.paidLinks : w.paidSite, r);
      } else if (r.group === "unpaid") add(w.unpaid, r);
      else if (r.group === "review") add(w.review, r);
      else if (refunded) add(w.refunded, r);
      else add(w.closed, r);
      if (r.outstanding && r.outstanding > 0) {
        w.toDeliver += r.outstanding;
        w.toDeliverOrders += 1;
      }
    } else {
      if (r.group === "paid") add(p.referred.paid, r);
      else if (refunded) add(p.referred.refunded, r);
      else if (r.group === "review") add(p.referred.review, r);
    }
  }
  return out;
}

/**
 * Commission figures exactly as the partner page has always shown them:
 * owed is accrued, paid out is paid.
 */
async function commissionTotals(db: Database, partnerIds?: string[]) {
  const rows = await db
    .select({ partnerId: commissions.partnerId, status: commissions.status, amountCents: commissions.amountCents })
    .from(commissions)
    .where(partnerIds ? inArray(commissions.partnerId, partnerIds.length ? partnerIds : [""]) : undefined);
  const m = new Map<string, { owedCents: number; paidOutCents: number }>();
  for (const r of rows) {
    const c = m.get(r.partnerId) ?? { owedCents: 0, paidOutCents: 0 };
    if (r.status === "accrued") c.owedCents += r.amountCents;
    if (r.status === "paid") c.paidOutCents += r.amountCents;
    m.set(r.partnerId, c);
  }
  return m;
}

/** Totals for the given partners (or every partner with an attributed order). */
export async function partnerAttribution(db: Database, partnerIds?: string[], now: Date = new Date()) {
  const [rows, excluded, comm, logins] = await Promise.all([
    allOrderRows(db, now),
    excludedUserIds(db),
    commissionTotals(db, partnerIds),
    db.select({ id: partners.id, userId: partners.userId }).from(partners),
  ]);
  const out = attributeRows(rows, new Set(excluded), partnerIds, new Map(logins.map((p) => [p.id, p.userId])));
  for (const [id, c] of comm) {
    if (partnerIds && !partnerIds.includes(id)) continue;
    const p = out.get(id) ?? blank(id);
    p.commission = c;
    out.set(id, p);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Records that could belong to a partner but carry no partner id      */
/* ------------------------------------------------------------------ */

export type ReviewReason =
  | "hand_bulk_name_matches_one"
  | "hand_bulk_name_matches_many"
  | "hand_bulk_no_partner"
  | "manual_name_matches_partner"
  | "site_source_without_partner"
  | "site_bought_by_partner_login_unattributed"
  | "site_partner_and_affiliate";

export const REVIEW_REASON_LABEL: Record<ReviewReason, string> = {
  hand_bulk_name_matches_one: "Bulk order typed by hand. The name looks like one partner, but the record has no partner on it.",
  hand_bulk_name_matches_many: "Bulk order typed by hand. The name looks like more than one partner.",
  hand_bulk_no_partner: "Bulk order typed by hand with no partner on it, and the name matches no partner.",
  manual_name_matches_partner: "Manual sale whose name looks like a partner. It has no partner on it.",
  site_source_without_partner: "Site order marked as a partner or referral sale, but no partner is stored on it.",
  site_bought_by_partner_login_unattributed: "Site order bought from a partner's own login, but not attributed to the partner.",
  site_partner_and_affiliate: "Site order credited to a partner and an affiliate at the same time. It is in the partner's figures; check that is right.",
};

export type ReviewCandidate = {
  kind: "bulk" | "manual" | "site";
  id: string;
  ref: string;
  /** Name as typed on the record (admin screen only; never printed by scripts). */
  name: string;
  at: Date;
  accounts: number | null;
  amountCents: number;
  reason: ReviewReason;
  /** Partners the name looks like. A hint for the owner, never applied. */
  possiblePartnerIds: string[];
  href: string;
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Partners whose business name and the typed name contain one another (whole words, case and punctuation ignored). */
export function nameMatches(name: string, list: { id: string; businessName: string }[]): string[] {
  const n = ` ${norm(name)} `;
  if (n.trim().length < 3) return [];
  return list
    .filter((p) => {
      const b = ` ${norm(p.businessName)} `;
      return b.trim().length >= 3 && (n.includes(b) || b.includes(n));
    })
    .map((p) => p.id);
}

/**
 * A dry run for the owner: historical records that may belong to a partner
 * but cannot be attributed without a guess. Read only; nothing is matched or
 * changed. Paid hand entries only, since only those are in revenue.
 */
export async function attributionReview(db: Database): Promise<ReviewCandidate[]> {
  const excluded = await excludedUserIds(db);
  const [partnerList, handBulk, manual, siteRows] = await Promise.all([
    db.select({ id: partners.id, businessName: partners.businessName, userId: partners.userId }).from(partners),
    db
      .select({ b: bulkSales })
      .from(bulkSales)
      .leftJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
      .where(and(isNull(bulkPaymentLinks.bulkSaleId), or(isNull(bulkSales.paymentStatus), eq(bulkSales.paymentStatus, "paid")))),
    db.select().from(manualOrders),
    db
      .select({ o: orders, email: users.email })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .where(inArray(orders.paymentStatus, ["paid", "refunded"])),
  ]);
  const byUser = new Map(partnerList.filter((p) => p.userId).map((p) => [p.userId!, p.id]));
  const out: ReviewCandidate[] = [];

  for (const { b } of handBulk) {
    const m = nameMatches(b.coachName, partnerList);
    out.push({
      kind: "bulk",
      id: b.id,
      ref: "",
      name: b.coachName,
      at: b.soldAt,
      accounts: b.accounts,
      amountCents: b.revenueCents,
      reason: m.length === 1 ? "hand_bulk_name_matches_one" : m.length > 1 ? "hand_bulk_name_matches_many" : "hand_bulk_no_partner",
      possiblePartnerIds: m,
      href: `/admin/allocations/bulk/${b.id}`,
    });
  }
  for (const mo of manual) {
    const m = nameMatches(mo.customerName, partnerList);
    if (!m.length) continue;
    out.push({
      kind: "manual",
      id: mo.id,
      ref: "",
      name: mo.customerName,
      at: mo.soldAt,
      accounts: null,
      amountCents: mo.amountCents,
      reason: "manual_name_matches_partner",
      possiblePartnerIds: m,
      href: `/admin/allocations/manual/${mo.id}`,
    });
  }
  const skip = new Set(excluded);
  for (const { o, email } of siteRows) {
    if (skip.has(o.userId)) continue;
    const base = {
      kind: "site" as const,
      id: o.id,
      ref: o.orderCode,
      name: email,
      at: o.paidAt ?? o.createdAt,
      accounts: o.quantity,
      amountCents: o.totalCents,
      href: `/admin/orders/${o.orderCode}`,
    };
    const ownPartner = byUser.get(o.userId);
    if (!o.partnerId && o.source !== "retail") out.push({ ...base, reason: "site_source_without_partner", possiblePartnerIds: ownPartner ? [ownPartner] : [] });
    else if (!o.partnerId && ownPartner) out.push({ ...base, reason: "site_bought_by_partner_login_unattributed", possiblePartnerIds: [ownPartner] });
    else if (o.partnerId && o.affiliateId) out.push({ ...base, reason: "site_partner_and_affiliate", possiblePartnerIds: [o.partnerId] });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}
