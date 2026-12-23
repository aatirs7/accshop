import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { bulkSales, manualOrders, orders, partners, products, sourceTags, stockAccounts, stockThresholds } from "@/lib/db/schema";
import { setLowStockThreshold } from "@/lib/finance/reports";
import { shopDateString } from "@/lib/orders/status";
import type { Db } from "@/lib/purchasing/store";
import { CHANNELS, CHANNEL_LABEL, KNOWN_BY_LABEL, PLATFORMS, PLATFORM_LABEL } from "@/lib/sources/constants";
import { SourceRefusal, changeSource, getSource, toDraft, type SaleRef, type SourceChoice } from "@/lib/sources/store";
import { ConnectorError, plural, type Kind, type Saved } from "./kit";
import { cleanName, parseSaleId, saleId } from "./records";
import { holdSale } from "./sale";
import { entry, id, read, safeText, type Tool } from "./tool";

/** Small desk work: where a sale came from, an owner note, and the low stock level. None of it touches money or stock. */
export type DeskEntry =
  | { action: "sale_source"; ref: SaleRef; choice: SourceChoice }
  | { action: "note"; target: { sale: SaleRef } | { partnerId: string }; text: string }
  | { action: "stock_alert"; productId: string; level: number };
type S = { name: string; row: unknown };
type T = Record<string, unknown>;

async function open(tx: Db, e: DeskEntry): Promise<S> {
  if (e.action === "stock_alert") {
    const [p] = await tx.select({ name: products.name }).from(products).where(eq(products.id, e.productId)).for("update");
    if (!p) throw new ConnectorError("Product not found. Use list_stock_levels to get its id.");
    return { name: p.name, row: p };
  }
  if (e.action === "note" && "partnerId" in e.target) {
    const [p] = await tx.select({ name: partners.businessName, notes: partners.notes }).from(partners).where(eq(partners.id, e.target.partnerId)).for("update");
    if (!p) throw new ConnectorError("Partner not found. Use list_partners to get its id.");
    return { name: cleanName(p.name), row: p };
  }
  const s = await holdSale(tx, e.action === "sale_source" ? e.ref : (e.target as { sale: SaleRef }).sale);
  return { name: s.label, row: s.row };
}

const levelOf = async (tx: Db, productId: string) => (await tx.select({ n: stockThresholds.minReady }).from(stockThresholds).where(eq(stockThresholds.productId, productId)))[0]?.n ?? 0;
const sourceOf = async (tx: Db, ref: SaleRef) => {
  const row = await getSource(tx as never, ref);
  const d = row ? toDraft(row) : null;
  return d ? { channel: CHANNEL_LABEL[d.channel], platform: d.platform ? PLATFORM_LABEL[d.platform] : null, tracked_link: d.tag, known_by: KNOWN_BY_LABEL[d.knownBy] } : null;
};

async function state(tx: Db, e: DeskEntry, s: S) {
  if (e.action === "sale_source") return { e, s, source: await getSource(tx as never, e.ref), link: e.choice.tag ? await tx.select().from(sourceTags).where(eq(sourceTags.tag, e.choice.tag)) : null };
  return { e, s, level: e.action === "stock_alert" ? await levelOf(tx, e.productId) : null };
}

async function totals(tx: Db, s: S, saved: Saved | null, e: DeskEntry): Promise<T> {
  if (e.action === "sale_source") return { sale: s.name, source: (await sourceOf(tx, e.ref)) ?? "Not recorded" };
  if (e.action === "note") return { for: s.name, added: saved ? e.text : null };
  const ready = Number((await tx.select({ n: sql<number>`count(*)` }).from(stockAccounts).where(sql`${stockAccounts.productId} = ${e.productId} and ${stockAccounts.reviewStatus} = 'approved' and not ${stockAccounts.used}`))[0].n);
  const level = await levelOf(tx, e.productId);
  return { product: s.name, ready, alert_below: level || "Off", low: level > 0 && ready < level };
}

const NOTES = {
  order: { table: orders, column: orders.adminNotes, set: "adminNotes", max: 5000 },
  manual: { table: manualOrders, column: manualOrders.notes, set: "notes", max: 2000 },
  bulk: { table: bulkSales, column: bulkSales.notes, set: "notes", max: 2000 },
  partner: { table: partners, column: partners.notes, set: "notes", max: 5000 },
} as const;

async function apply(tx: Db, e: DeskEntry, s: S, userId: string): Promise<Saved> {
  const done = (type: string, key: string, action: string, what: string): Saved => ({ ids: [{ type, id: key }], orderIds: [], warnings: [], audits: [{ action, entityType: type, entityId: key, metadata: { what } }] });
  if (e.action === "sale_source") {
    try {
      const r = await tx.transaction((t) => changeSource(t, e.ref, e.choice, userId));
      if (!r.changed) throw new ConnectorError("That is already the recorded source. Nothing was saved.");
    } catch (err) {
      if (err instanceof SourceRefusal) throw new ConnectorError(err.message);
      throw err;
    }
    return done("sale", e.ref.id, "connector.sale_source", `Source of ${s.name}: ${CHANNEL_LABEL[e.choice.channel]}`);
  }
  if (e.action === "stock_alert") {
    if ((await levelOf(tx, e.productId)) === e.level) throw new ConnectorError("That is already the alert level. Nothing was saved.");
    if (!(await setLowStockThreshold(tx, e.productId, e.level, userId))) throw new ConnectorError("That level could not be saved.");
    return done("product", e.productId, "stock_threshold.set", e.level ? `Low stock alert for ${s.name}: below ${e.level}` : `Low stock alert for ${s.name}: off`);
  }
  const [kind, key] = "partnerId" in e.target ? (["partner", e.target.partnerId] as const) : ([e.target.sale.kind, e.target.sale.id] as const);
  const n = NOTES[kind];
  const line = `${shopDateString(new Date())}: ${e.text}`;
  // Added under what is there, in the database itself, so the old note is never read out or replaced.
  const hit = await tx
    .update(n.table)
    .set({ [n.set]: sql`case when coalesce(${n.column}, '') = '' then ${line} else ${n.column} || ${`\n${line}`} end` })
    .where(sql`${n.table.id} = ${key} and length(coalesce(${n.column}, '')) + ${line.length + 1} <= ${n.max}`)
    .returning({ id: n.table.id });
  if (!hit.length) throw new ConnectorError("The note there is already full, so this would not fit. Shorten it in the shop admin first.");
  return done(kind === "partner" ? "partner" : "sale", key, "connector.note_added", `Added a note to ${s.name}`);
}

export const desk: Kind<DeskEntry, S, T> = {
  needs: "desk",
  open,
  state,
  totals,
  apply,
  describe: async (_, e, r) => {
    if (e.action === "note") return [`Add this owner note to ${r.subject.name}: ${e.text}`, "It goes under any note already there, with today's date. Only you see it in the shop admin.", "It can be edited or removed in the shop admin, not here."];
    if (e.action === "stock_alert") {
      return [`Low stock alert for ${r.subject.name}: ${e.level ? `warn below ${plural(e.level, "ready account")}` : "off"}. It was ${r.before.alert_below === "Off" ? "off" : `below ${r.before.alert_below}`}.`, `${r.after.ready} ready now, so it ${r.after.low ? "will show as low" : "will not show as low"}.`, "Set the old level again to undo it."];
    }
    const text = (t: T) => {
      const x = t.source as Record<string, string | null> | string;
      return typeof x === "string" ? x : [x.channel, x.platform, x.tracked_link && `link ${x.tracked_link}`, x.known_by].filter(Boolean).join(", ");
    };
    return [`Where ${r.subject.name} came from.`, `Before: ${text(r.before)}.`, `After: ${text(r.after)}.`, "This is for reports only. It changes no price, commission or total. Pick the old source again to undo it."];
  },
};

export const DESK_TOOLS: Record<string, Tool> = {
  list_tracked_links: read("Your tracked links, for recording where a sale came from: tag, name, source and platform.", z.strictObject({}), async (db) => ({
    links: (await db.select({ tag: sourceTags.tag, label: sourceTags.label, channel: sourceTags.channel, platform: sourceTags.platform, active: sourceTags.active }).from(sourceTags).orderBy(asc(sourceTags.tag))).map((t) => ({ tracked_link: t.tag, name: cleanName(t.label), source: t.channel, platform: t.platform, active: t.active })),
  })),
  list_stock_levels: read("Products with their low stock alert level.", z.strictObject({}), async (db) => ({
    products: (await db.select({ id: products.id, name: products.name, level: stockThresholds.minReady }).from(products).leftJoin(stockThresholds, eq(stockThresholds.productId, products.id)).orderBy(asc(products.sort))).map((p) => ({ product_id: p.id, product: p.name, alert_below: p.level || null })),
  })),
  prepare_sale_source: entry(
    "Prepare where one sale came from, for reports only. known_by is buyer_said when the buyer told the owner, otherwise owner_chose. A tracked link decides the source and platform by itself. Never guess a source.",
    z.strictObject({ sale_id: saleId, source: z.enum(CHANNELS), platform: z.enum(PLATFORMS).nullish(), tracked_link: z.string().trim().max(80).nullish(), known_by: z.enum(["buyer_said", "owner_chose"]).default("owner_chose") }),
    (a) => ({
      action: "sale_source",
      ref: parseSaleId(a.sale_id),
      // The same tidying as the admin form.
      choice: { channel: a.source, platform: a.source === "unknown" ? null : a.source === "website" ? "website" : (a.platform ?? null), tag: a.source === "unknown" ? null : a.tracked_link || null, knownBy: a.source === "unknown" ? null : a.known_by },
    }),
  ),
  prepare_note: entry(
    "Prepare a private owner note on one sale or one partner. It is added under any note already there, which is never shown. Give a sale_id or a partner_id, not both.",
    z.strictObject({ sale_id: saleId.optional(), partner_id: id.optional(), note: safeText(1000) }),
    (a) => {
      if (!a.sale_id === !a.partner_id) throw new ConnectorError("Give either a sale_id or a partner_id.");
      return { action: "note", target: a.partner_id ? { partnerId: a.partner_id } : { sale: parseSaleId(a.sale_id!) }, text: a.note };
    },
  ),
  prepare_stock_alert: entry("Prepare the low stock alert for one product: warn when fewer than this many accounts are ready. 0 switches it off.", z.strictObject({ product_id: id, alert_below: z.number().int().min(0).max(10_000) }), (a) => ({ action: "stock_alert", productId: a.product_id, level: a.alert_below })),
};
