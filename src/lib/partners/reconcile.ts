import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { excludedUserIds } from "@/lib/finance/reports";
import { attributionReview, partnerAttribution, type ReviewReason } from "@/lib/partners/attribution";

/**
 * Post-release check: partner totals as the Partners screens show them,
 * against the same totals summed straight from the order tables with plain
 * SQL. Ids, counts and cents only: no names, emails or customer data.
 * Read only; the script runs it inside a read-only transaction.
 */

export type Figures = {
  linkPaidOrders: number;
  linkPaidAccounts: number;
  linkPaidCents: number;
  sitePaidOrders: number;
  sitePaidAccounts: number;
  sitePaidCents: number;
  referredPaidOrders: number;
  referredPaidAccounts: number;
  referredPaidCents: number;
  unpaidLinkOrders: number;
  unpaidLinkCents: number;
};

const zero = (): Figures => ({
  linkPaidOrders: 0,
  linkPaidAccounts: 0,
  linkPaidCents: 0,
  sitePaidOrders: 0,
  sitePaidAccounts: 0,
  sitePaidCents: 0,
  referredPaidOrders: 0,
  referredPaidAccounts: 0,
  referredPaidCents: 0,
  unpaidLinkOrders: 0,
  unpaidLinkCents: 0,
});

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (Array.isArray(r) ? r : ((r as { rows?: Row[] }).rows ?? []));
const n = (v: unknown) => Number(v ?? 0);

/** Straight from the tables, written independently of the app's read model. */
async function fromTables(db: Database, now: Date): Promise<Map<string, Figures>> {
  const excluded = await excludedUserIds(db);
  const notExcluded = excluded.length ? sql`and o.user_id not in (${sql.join(excluded.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const out = new Map<string, Figures>();
  const get = (id: string) => out.get(id) ?? (out.set(id, zero()), out.get(id)!);

  const links = rowsOf(
    await db.execute(sql`
      select l.partner_id as pid,
        count(*) filter (where b.payment_status = 'paid' and (l.review_opened_at is null or l.review_resolved_at is not null)) as paid_n,
        coalesce(sum(l.quantity) filter (where b.payment_status = 'paid' and (l.review_opened_at is null or l.review_resolved_at is not null)), 0) as paid_q,
        coalesce(sum(l.total_cents) filter (where b.payment_status = 'paid' and (l.review_opened_at is null or l.review_resolved_at is not null)), 0) as paid_c,
        count(*) filter (where coalesce(b.payment_status, 'unpaid') = 'unpaid' and l.expires_at >= ${now}) as unpaid_n,
        coalesce(sum(l.total_cents) filter (where coalesce(b.payment_status, 'unpaid') = 'unpaid' and l.expires_at >= ${now}), 0) as unpaid_c
      from bulk_payment_links l join bulk_sales b on b.id = l.bulk_sale_id
      group by l.partner_id`),
  );
  for (const r of links) {
    const f = get(String(r.pid));
    f.linkPaidOrders = n(r.paid_n);
    f.linkPaidAccounts = n(r.paid_q);
    f.linkPaidCents = n(r.paid_c);
    f.unpaidLinkOrders = n(r.unpaid_n);
    f.unpaidLinkCents = n(r.unpaid_c);
  }

  const site = rowsOf(
    await db.execute(sql`
      select o.partner_id as pid,
        case when o.source = 'partner' or o.user_id = p.user_id then 'partner' else 'referral' end as src,
        count(*) as c, coalesce(sum(o.quantity), 0) as q, coalesce(sum(o.total_cents), 0) as t
      from orders o join partners p on p.id = o.partner_id
      where o.payment_status = 'paid' and o.source in ('partner', 'referral') ${notExcluded}
      group by 1, 2`),
  );
  for (const r of site) {
    const f = get(String(r.pid));
    if (r.src === "partner") {
      f.sitePaidOrders = n(r.c);
      f.sitePaidAccounts = n(r.q);
      f.sitePaidCents = n(r.t);
    } else {
      f.referredPaidOrders = n(r.c);
      f.referredPaidAccounts = n(r.q);
      f.referredPaidCents = n(r.t);
    }
  }
  return out;
}

export type ReconcileResult = {
  partners: { partnerId: string; app: Figures; tables: Figures; match: boolean }[];
  /** Paid link orders in recognised revenue, and how they split between partner figures and review. */
  global: {
    recognisedPaidLinkOrders: number;
    recognisedPaidLinkCents: number;
    attributedPaidLinkOrders: number;
    attributedPaidLinkCents: number;
    paidUnderReviewOrders: number;
    paidUnderReviewCents: number;
    /** Link orders whose stored link total differs from the bulk order revenue. */
    linkTotalMismatches: number;
    /** Link orders appearing under more than one partner (must be 0). */
    duplicateAttributions: number;
  };
  review: Record<ReviewReason, number>;
  ok: boolean;
};

export async function reconcilePartners(db: Database, now: Date = new Date()): Promise<ReconcileResult> {
  const [app, tables] = await Promise.all([partnerAttribution(db, undefined, now), fromTables(db, now)]);
  const ids = [...new Set([...app.keys(), ...tables.keys()])].sort();
  const partners = ids.map((partnerId) => {
    const a = app.get(partnerId);
    const appF: Figures = a
      ? {
          linkPaidOrders: a.wholesale.paidLinks.orders,
          linkPaidAccounts: a.wholesale.paidLinks.accounts,
          linkPaidCents: a.wholesale.paidLinks.cents,
          sitePaidOrders: a.wholesale.paidSite.orders,
          sitePaidAccounts: a.wholesale.paidSite.accounts,
          sitePaidCents: a.wholesale.paidSite.cents,
          referredPaidOrders: a.referred.paid.orders,
          referredPaidAccounts: a.referred.paid.accounts,
          referredPaidCents: a.referred.paid.cents,
          unpaidLinkOrders: a.wholesale.unpaid.orders,
          unpaidLinkCents: a.wholesale.unpaid.cents,
        }
      : zero();
    const t = tables.get(partnerId) ?? zero();
    const match = (Object.keys(appF) as (keyof Figures)[]).every((k) => appF[k] === t[k]);
    return { partnerId, app: appF, tables: t, match };
  });

  const [g] = rowsOf(
    await db.execute(sql`
      select
        count(*) filter (where b.payment_status = 'paid') as rec_n,
        coalesce(sum(b.revenue_cents) filter (where b.payment_status = 'paid'), 0) as rec_c,
        count(*) filter (where b.payment_status = 'paid' and l.review_opened_at is not null and l.review_resolved_at is null) as rev_n,
        coalesce(sum(b.revenue_cents) filter (where b.payment_status = 'paid' and l.review_opened_at is not null and l.review_resolved_at is null), 0) as rev_c,
        count(*) filter (where l.total_cents <> b.revenue_cents) as mism,
        count(*) - count(distinct l.bulk_sale_id) as dup
      from bulk_payment_links l join bulk_sales b on b.id = l.bulk_sale_id`),
  );
  const attributedPaidLinkOrders = partners.reduce((s, p) => s + p.app.linkPaidOrders, 0);
  const attributedPaidLinkCents = partners.reduce((s, p) => s + p.app.linkPaidCents, 0);
  const global = {
    recognisedPaidLinkOrders: n(g?.rec_n),
    recognisedPaidLinkCents: n(g?.rec_c),
    attributedPaidLinkOrders,
    attributedPaidLinkCents,
    paidUnderReviewOrders: n(g?.rev_n),
    paidUnderReviewCents: n(g?.rev_c),
    linkTotalMismatches: n(g?.mism),
    duplicateAttributions: n(g?.dup),
  };

  const review = {} as Record<ReviewReason, number>;
  for (const c of await attributionReview(db)) review[c.reason] = (review[c.reason] ?? 0) + 1;

  const ok =
    partners.every((p) => p.match) &&
    global.attributedPaidLinkOrders + global.paidUnderReviewOrders === global.recognisedPaidLinkOrders &&
    // With no link total mismatches, attributed plus under review equals recognised revenue to the cent.
    (global.linkTotalMismatches > 0 || global.attributedPaidLinkCents + global.paidUnderReviewCents === global.recognisedPaidLinkCents) &&
    global.duplicateAttributions === 0;
  return { partners, global, review, ok };
}
