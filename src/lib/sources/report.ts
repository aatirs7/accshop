import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { bulkPaymentLinks, bulkSales, orders, partners, saleSources, sourceTags } from "@/lib/db/schema";
import { inWindow, overviewProfit, sumProfit, type DateWindow, type DatedOrder, type LegacyTotals } from "@/lib/finance/profit";
import { CHANNELS, HEARD_FROM, PLATFORMS, type Channel, type Platform, type TagChannel } from "./constants";

/**
 * Sales by source. Read only, and it works out no money of its own: every
 * figure is the Overview's calculation (sumProfit and overviewProfit) run on
 * one group of the Overview's own orders. Each order is in exactly one group
 * of each split, so every split adds up to the Overview's totals.
 *
 * Older sales (before costs were tracked per account) are only known as one
 * total per period. They have no source record, so that total is "not
 * recorded", and "older" in the other splits.
 */

export type Figures = { sales: number; revenueCents: number; contributionCents: number; accounts: number };
export type ChannelKey = Channel | "not_recorded";
export type BuyerType = "retail" | "wholesale" | "older";
export type RepeatStatus = "new" | "repeat" | "unknown" | "older";
export type PayKey = (typeof orders.$inferSelect)["paymentMethod"] | "unknown" | "older";
type ChannelOf = { channel: ChannelKey; platform: Platform | null };
type Split<K> = ({ key: K } & Figures)[];

export type SourceSplit = Figures & {
  /** Sales with a record that says unknown, and sales with no record at all. Never spread over the others. */
  unknownSales: number;
  notRecordedSales: number;
  /** By last touch. */
  channels: (ChannelOf & Figures)[];
  buyerTypes: Split<BuyerType>;
  repeat: Split<RepeatStatus>;
  paymentMethods: Split<PayKey>;
  /** A separate view of the same sales, counts only. Never add it to `channels`. */
  firstTouch: (ChannelOf & { sales: number })[];
  /** Sales whose last touch points to one of the owner's links. */
  tags: { tag: string; channel: TagChannel; sales: number; accounts: number }[];
};

export type SaleFact = {
  last: ChannelOf;
  first: ChannelOf;
  tag: { tag: string; channel: TagChannel } | null;
  buyer: Exclude<BuyerType, "older">;
  repeat: Exclude<RepeatStatus, "older">;
  pay: Exclude<PayKey, "older">;
};
export type SaleFacts = Map<string, SaleFact>;

const keyOf = (o: Pick<DatedOrder, "kind" | "id">) => `${o.kind}:${o.id}`;
const NOT_RECORDED: ChannelOf = { channel: "not_recorded", platform: null };
const UNKNOWN: ChannelOf = { channel: "unknown", platform: null };

/** Source, buyer type, repeat status and payment method of each sale, read from the sale's own records. */
export async function saleFacts(db: Database, sales: DatedOrder[]): Promise<SaleFacts> {
  const retailIds = sales.filter((s) => s.kind === "retail").map((s) => s.id);
  const [records, site, paidSite, links, logins] = await Promise.all([
    db.select({ s: saleSources, tagChannel: sourceTags.channel }).from(saleSources).leftJoin(sourceTags, eq(sourceTags.tag, saleSources.lastTag)),
    retailIds.length
      ? db
          .select({ id: orders.id, userId: orders.userId, partnerId: orders.partnerId, source: orders.source, paymentMethod: orders.paymentMethod })
          .from(orders)
          .where(inArray(orders.id, retailIds))
      : [],
    db.select({ userId: orders.userId, at: orders.paidAt }).from(orders).where(and(eq(orders.paymentStatus, "paid"), isNotNull(orders.paidAt))),
    db
      .select({ id: bulkSales.id, partnerId: bulkPaymentLinks.partnerId, at: bulkSales.soldAt, status: bulkSales.paymentStatus })
      .from(bulkPaymentLinks)
      .innerJoin(bulkSales, eq(bulkSales.id, bulkPaymentLinks.bulkSaleId)),
    db.select({ id: partners.id, userId: partners.userId }).from(partners),
  ]);

  const recordBy = new Map(
    records.map((r) => [r.s.orderId ? `retail:${r.s.orderId}` : r.s.bulkSaleId ? `bulk:${r.s.bulkSaleId}` : `manual:${r.s.manualOrderId}`, r]),
  );
  const siteBy = new Map(site.map((o) => [o.id, o]));
  const linkBy = new Map(links.map((l) => [l.id, l]));
  const partnerLogin = new Map(logins.map((p) => [p.id, p.userId]));
  const partnerOf = new Map(logins.flatMap((p) => (p.userId ? [[p.userId, p.id] as const] : [])));

  // One account: the buyer's own, or the partner it belongs to, so a partner's
  // site orders and payment links are one history.
  const account = (userId: string) => (partnerOf.has(userId) ? `partner:${partnerOf.get(userId)}` : `user:${userId}`);
  const firstPaid = new Map<string, number>();
  const paid = (who: string, at: Date) => firstPaid.set(who, Math.min(firstPaid.get(who) ?? Infinity, at.getTime()));
  for (const o of paidSite) if (o.at) paid(account(o.userId), o.at);
  for (const l of links) if (l.status === "paid") paid(`partner:${l.partnerId}`, l.at);
  for (const s of sales) {
    const buyer = s.kind === "bulk" ? recordBy.get(keyOf(s))?.s.movedBuyerUserId : null;
    if (buyer) paid(account(buyer), s.saleAt);
  }

  const out: SaleFacts = new Map();
  for (const s of sales) {
    const rec = recordBy.get(keyOf(s));
    const order = s.kind === "retail" ? siteBy.get(s.id) : undefined;
    const link = s.kind === "bulk" ? linkBy.get(s.id) : undefined;
    const buyerId = order?.userId ?? rec?.s.movedBuyerUserId ?? null;
    const who = link ? `partner:${link.partnerId}` : buyerId ? account(buyerId) : null;
    // The partner pages' own rule (attributionKind): the partner bought it, whatever code came with it.
    const partnerBuy = Boolean(order?.partnerId && (order.source === "partner" || partnerLogin.get(order.partnerId) === order.userId));
    out.set(keyOf(s), {
      last: rec ? { channel: rec.s.lastChannel as Channel, platform: rec.s.lastPlatform as Platform | null } : NOT_RECORDED,
      first: !rec ? NOT_RECORDED : rec.s.firstChannel ? { channel: rec.s.firstChannel as Channel, platform: rec.s.firstPlatform as Platform | null } : UNKNOWN,
      tag: rec?.s.lastTag && rec.tagChannel ? { tag: rec.s.lastTag, channel: rec.tagChannel as TagChannel } : null,
      buyer: s.kind === "bulk" || partnerBuy ? "wholesale" : "retail",
      // Only an account can be recognised. A name typed by hand is never matched.
      repeat: who === null ? "unknown" : (firstPaid.get(who) ?? Infinity) < s.saleAt.getTime() ? "repeat" : "new",
      pay: order?.paymentMethod ?? (link ? "blitz" : (rec?.s.movedPaymentMethod ?? "unknown")),
    });
  }
  return out;
}

/**
 * What buyers said at checkout, for the sales of one period. Only the owner's
 * page uses this: it is a view of its own and is not part of the ASID feed.
 * `counted` is how many of them had nothing better known, so the answer is
 * the source in the lists above.
 */
export async function heardAnswers(db: Database, sales: Pick<DatedOrder, "kind" | "id" | "saleAt">[], w: DateWindow) {
  const sold = new Set(sales.filter((s) => inWindow(s.saleAt, w)).map(keyOf));
  const rows = (await db.select().from(saleSources).where(isNotNull(saleSources.heardFrom))).filter((r) => sold.has(r.orderId ? `retail:${r.orderId}` : `bulk:${r.bulkSaleId}`));
  return HEARD_FROM.map((h) => {
    const said = rows.filter((r) => r.heardFrom === h.key);
    // A typed code is "buyer said" too, but it carries the moment it was typed.
    const counted = said.filter((r) => r.knownBy === "buyer_said" && !r.lastAt && r.lastChannel === h.channel && r.lastPlatform === h.platform);
    return { key: h.key, label: h.label, sales: said.length, counted: counted.length };
  }).filter((h) => h.sales > 0);
}

const NO_LEGACY: LegacyTotals = {
  siteRevenueCents: 0,
  siteMarginCents: 0,
  siteOrders: 0,
  siteAccounts: 0,
  bulkRevenueCents: 0,
  bulkTypedProfitCents: 0,
  bulkOrders: 0,
  bulkAccounts: 0,
  manualRevenueCents: 0,
  manualTypedProfitCents: 0,
  manualOrders: 0,
  replacementCents: 0,
};

function figures(list: DatedOrder[], legacy: LegacyTotals, w: DateWindow): Figures {
  const p = overviewProfit(legacy, sumProfit(list, w));
  return { sales: p.orders.site + p.orders.manual + p.orders.bulk, revenueCents: p.revenueCents, contributionCents: p.contributionCents, accounts: p.orders.accounts };
}

/** The list's own order, with anything not on it (not recorded, no platform) last. */
const rank = (list: readonly string[], v: string | null) => {
  const i = v === null ? -1 : list.indexOf(v);
  return i < 0 ? list.length : i;
};
const byChannel = (a: ChannelOf, b: ChannelOf) => rank(CHANNELS, a.channel) - rank(CHANNELS, b.channel) || rank(PLATFORMS, a.platform) - rank(PLATFORMS, b.platform);
const idOf = (c: ChannelOf) => `${c.channel}|${c.platform ?? ""}`;

/** One period. `legacy` is the Overview's own total of older sales for the same window. */
export function splitSources(fresh: DatedOrder[], legacy: LegacyTotals, w: DateWindow, facts: SaleFacts): SourceSplit {
  // A sale from an earlier period is here too when a replacement on it falls in this one: a cost with no sale.
  const inPeriod = fresh.filter((o) => inWindow(o.saleAt, w) || o.replacements.some((r) => inWindow(r.at, w)));
  const sold = inPeriod.filter((o) => inWindow(o.saleAt, w));
  const fact = (o: DatedOrder) => facts.get(keyOf(o))!;
  const hasOlder = Object.values(legacy).some((n) => n !== 0);

  const group = (id: (o: DatedOrder) => string, older: string) => {
    const m = new Map<string, DatedOrder[]>();
    for (const o of inPeriod) m.set(id(o), [...(m.get(id(o)) ?? []), o]);
    if (hasOlder && !m.has(older)) m.set(older, []);
    return [...m].map(([key, list]) => ({ key, ...figures(list, key === older ? legacy : NO_LEGACY, w) }));
  };
  const split = <K extends string>(id: (o: DatedOrder) => K) => (group(id, "older") as Split<K | "older">).sort((a, b) => (a.key < b.key ? -1 : 1));
  const parse = (key: string): ChannelOf => {
    const [channel, platform] = key.split("|");
    return { channel: channel as ChannelKey, platform: (platform || null) as Platform | null };
  };

  const channels = group((o) => idOf(fact(o).last), idOf(NOT_RECORDED))
    .map(({ key, ...f }) => ({ ...parse(key), ...f }))
    .sort(byChannel);
  const total = figures(inPeriod, legacy, w);
  const salesOf = (c: ChannelKey) => channels.filter((x) => x.channel === c).reduce((t, x) => t + x.sales, 0);

  const firsts = new Map<string, number>();
  for (const o of sold) firsts.set(idOf(fact(o).first), (firsts.get(idOf(fact(o).first)) ?? 0) + 1);
  const olderSales = legacy.siteOrders + legacy.bulkOrders + legacy.manualOrders;
  if (olderSales) firsts.set(idOf(NOT_RECORDED), (firsts.get(idOf(NOT_RECORDED)) ?? 0) + olderSales);

  const tags = new Map<string, SourceSplit["tags"][number]>();
  for (const o of sold) {
    const t = fact(o).tag;
    if (!t) continue;
    const row = tags.get(t.tag) ?? { ...t, sales: 0, accounts: 0 };
    row.sales += 1;
    row.accounts += o.accountsSold;
    tags.set(t.tag, row);
  }

  return {
    ...total,
    unknownSales: salesOf("unknown"),
    notRecordedSales: salesOf("not_recorded"),
    channels,
    buyerTypes: split((o) => fact(o).buyer),
    repeat: split((o) => fact(o).repeat),
    paymentMethods: split((o) => fact(o).pay),
    firstTouch: [...firsts].map(([key, sales]) => ({ ...parse(key), sales })).sort(byChannel),
    tags: [...tags.values()].sort((a, b) => (a.tag < b.tag ? -1 : 1)),
  };
}
