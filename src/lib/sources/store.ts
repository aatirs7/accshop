import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { auditLogs, saleSources, sourceTags } from "@/lib/db/schema";
import {
  isChannel,
  isPlatform,
  isTagChannel,
  type Channel,
  type HeardFrom,
  type KnownBy,
  type Platform,
  type SourceDraft,
  type TagChannel,
  type TagOption,
} from "./constants";
import { readTouches, resolveSource, UNKNOWN_SOURCE, type ResolvedSource, type SourcePoint } from "./touch";

/**
 * Saves and changes where a sale came from. Reporting only: nothing here
 * reads or writes an order's price, credit, commission or totals, and
 * nothing that decides those reads this.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type SaleRef = { kind: "order" | "bulk" | "manual"; id: string };
export type SaleSourceRow = typeof saleSources.$inferSelect;

const COLUMN = { order: saleSources.orderId, bulk: saleSources.bulkSaleId, manual: saleSources.manualOrderId } as const;
const ENTITY = { order: "order", bulk: "bulk_sale", manual: "manual_order" } as const;
const saleKey = (s: SaleRef) =>
  s.kind === "order" ? { orderId: s.id } : s.kind === "bulk" ? { bulkSaleId: s.id } : { manualOrderId: s.id };

const lastCols = (p: SourcePoint) => ({ lastChannel: p.channel, lastPlatform: p.platform, lastTag: p.tag, lastAt: p.at, knownBy: p.knownBy });

export async function insertSource(tx: Tx, sale: SaleRef, src: ResolvedSource, setBy: string | null): Promise<void> {
  await tx.insert(saleSources).values({
    ...saleKey(sale),
    ...lastCols(src.last),
    firstChannel: src.first?.channel ?? null,
    firstPlatform: src.first?.platform ?? null,
    firstTag: src.first?.tag ?? null,
    firstAt: src.first?.at ?? null,
    heardFrom: src.heard ?? null,
    setBy,
  });
}

/**
 * For checkout and payment links: saved with the order in the caller's
 * transaction, but behind a savepoint, so a problem here leaves the sale
 * "not recorded" and never stops the order.
 */
export async function insertSourceSafely(tx: Tx, sale: SaleRef, src: ResolvedSource, setBy: string | null): Promise<void> {
  try {
    await tx.transaction((sp) => insertSource(sp as Tx, sale, src, setBy));
  } catch (e) {
    console.error("[sources] not saved, the order went ahead:", e instanceof Error ? e.name : "unknown error");
  }
}

/** Works out a site order's source from the cookie. Never throws: a problem means unknown. */
export async function sourceAtCheckout(
  db: Database,
  input: { cookie: string | undefined; referred: boolean; codeTyped: boolean; partnerPrice: boolean; heard?: HeardFrom | null; now?: Date },
): Promise<ResolvedSource> {
  try {
    const now = input.now ?? new Date();
    const touches = readTouches(input.cookie, now);
    const asked = [touches?.first, touches?.last].flatMap((t) => (t?.kind === "tag" ? [t.tag] : []));
    const rows = asked.length
      ? await db.select().from(sourceTags).where(and(inArray(sourceTags.tag, asked), eq(sourceTags.active, true)))
      : [];
    const tags = new Map(rows.map((r) => [r.tag, { channel: r.channel as Channel, platform: r.platform as Platform | null }]));
    return resolveSource({ touches, tags, referred: input.referred, codeTyped: input.codeTyped, partnerPrice: input.partnerPrice, heard: input.heard, now });
  } catch (e) {
    console.error("[sources] not worked out, saved as unknown:", e instanceof Error ? e.name : "unknown error");
    // A link may have been missed here, so the answer is kept but not counted.
    return input.heard ? { ...UNKNOWN_SOURCE, heard: input.heard.key } : UNKNOWN_SOURCE;
  }
}

/** A payment link or portal order is made for one approved partner, so the relationship itself is on record. */
export const PARTNER_ORDER_SOURCE: ResolvedSource = {
  first: null,
  last: { channel: "wholesale", platform: null, tag: null, at: null, knownBy: "shop_record" },
};

export async function getSource(db: Database | Tx, sale: SaleRef): Promise<SaleSourceRow | null> {
  const [row] = await db.select().from(saleSources).where(eq(COLUMN[sale.kind], sale.id));
  return row ?? null;
}

export function toDraft(row: SaleSourceRow): SourceDraft {
  return { channel: row.lastChannel as Channel, platform: row.lastPlatform as Platform | null, tag: row.lastTag, knownBy: row.knownBy as KnownBy };
}

/** The recorded source of each listed sale. One that isn't in the map was never recorded. */
export async function draftsFor(db: Database, kind: SaleRef["kind"], ids: string[]): Promise<Map<string, SourceDraft>> {
  const col = COLUMN[kind];
  const rows = ids.length ? await db.select().from(saleSources).where(inArray(col, ids)) : [];
  return new Map(rows.map((r) => [(r.orderId ?? r.bulkSaleId ?? r.manualOrderId)!, toDraft(r)]));
}

/** What a deleted sale's audit entry keeps about its source. */
export function sourceForAudit(row: SaleSourceRow | null) {
  return row ? { ...toDraft(row), ...(row.heardFrom ? { heardFrom: row.heardFrom } : {}) } : null;
}

export type SourceChoice = { channel: Channel; platform: Platform | null; tag: string | null; knownBy: "buyer_said" | "owner_chose" | null };
type Parsed = { ok: true; choice: SourceChoice | null } | { ok: false; error: string };

/** The source fields of an admin form. `choice` is null when the form didn't send them, so nothing changes. */
export function parseSourceForm(fd: FormData): Parsed {
  if (!fd.has("sourceChannel")) return { ok: true, choice: null };
  const text = (k: string) => String(fd.get(k) ?? "").trim();
  const channel = text("sourceChannel");
  const platform = text("sourcePlatform");
  const how = text("sourceKnownBy");
  if (!isChannel(channel)) return { ok: false, error: "Pick where the sale came from, or Unknown." };
  if (platform && !isPlatform(platform)) return { ok: false, error: "Pick a platform from the list." };
  return {
    ok: true,
    choice: {
      channel,
      platform: channel === "unknown" ? null : channel === "website" ? "website" : isPlatform(platform) ? platform : null,
      tag: channel === "unknown" ? null : text("sourceTag") || null,
      knownBy: how === "buyer_said" || how === "owner_chose" ? how : null,
    },
  };
}

/** A picked link decides the source and platform, so the two can never disagree. */
async function toPoint(tx: Tx, c: SourceChoice): Promise<SourcePoint | null> {
  let { channel, platform } = c;
  if (c.tag) {
    const [t] = await tx.select().from(sourceTags).where(eq(sourceTags.tag, c.tag));
    if (!t) return null;
    channel = t.channel as Channel;
    platform = t.platform as Platform | null;
  }
  return { channel, platform, tag: c.tag, at: null, knownBy: channel === "unknown" ? "unknown" : (c.knownBy ?? "owner_chose") };
}

const NO_SUCH_LINK = "That tracked link isn't on the list any more. Pick another or leave it empty.";

/** Thrown inside a transaction so the whole save rolls back with a plain message. */
export class SourceRefusal extends Error {}

/** A sale typed in by hand: its record starts at Unknown unless the owner said otherwise. */
export async function insertChosenSource(tx: Tx, sale: SaleRef, choice: SourceChoice | null, actorUserId: string): Promise<void> {
  const last = choice ? await toPoint(tx, choice) : UNKNOWN_SOURCE.last;
  if (!last) throw new SourceRefusal(NO_SUCH_LINK);
  await insertSource(tx, sale, { first: null, last }, actorUserId);
}

/**
 * The owner corrects the counted source. The first touch, if one was seen,
 * stays as it was. The change and its audit entry are saved together. A
 * sale from before sources were recorded has no record, and none is made.
 */
export async function changeSource(tx: Tx, sale: SaleRef, choice: SourceChoice, actorUserId: string): Promise<{ changed: boolean }> {
  const [row] = await tx.select().from(saleSources).where(eq(COLUMN[sale.kind], sale.id)).for("update");
  if (!row) throw new SourceRefusal("This sale is from before sources were recorded, so it stays as not recorded.");
  const next = await toPoint(tx, choice);
  if (!next) throw new SourceRefusal(NO_SUCH_LINK);
  const same = row.lastChannel === next.channel && row.lastPlatform === next.platform && row.lastTag === next.tag;
  // Saving a form without touching the source must not turn "tracked link" into "chosen by you".
  if (same && (choice.knownBy === null || choice.knownBy === row.knownBy || next.channel === "unknown")) return { changed: false };
  await tx
    .update(saleSources)
    .set({ ...lastCols(next), lastAt: same ? row.lastAt : null, setBy: actorUserId, setAt: new Date() })
    .where(eq(saleSources.id, row.id));
  await tx.insert(auditLogs).values({
    actorUserId,
    action: "sale_source.updated",
    entityType: ENTITY[sale.kind],
    entityId: sale.id,
    metadata: { before: toDraft(row), after: { channel: next.channel, platform: next.platform, tag: next.tag, knownBy: next.knownBy } },
  });
  return { changed: true };
}

/**
 * A site order becomes a bulk order: the same record is pointed at the new
 * sale, before the site order is removed. How it was paid and the buyer's
 * account id go with it, because nothing else keeps them after that.
 */
export async function moveSourceToBulk(
  tx: Tx,
  order: { id: string; userId: string; paymentMethod: SaleSourceRow["movedPaymentMethod"] },
  bulkSaleId: string,
): Promise<void> {
  await tx
    .update(saleSources)
    .set({ orderId: null, bulkSaleId, movedPaymentMethod: order.paymentMethod, movedBuyerUserId: order.userId })
    .where(eq(saleSources.orderId, order.id));
}

// ---------------------------------------------------------------------------
// Tracked links
// ---------------------------------------------------------------------------

export async function listTags(db: Database): Promise<(TagOption & { createdAt: Date })[]> {
  const rows = await db.select().from(sourceTags).orderBy(desc(sourceTags.createdAt), desc(sourceTags.tag));
  return rows.map((r) => ({ tag: r.tag, label: r.label, channel: r.channel as TagChannel, platform: r.platform as Platform | null, active: r.active, createdAt: r.createdAt }));
}

const TAG_PREFIX: Record<TagChannel, string> = { live: "live", post: "post", outreach: "dm", referral: "ref", other: "go" };
const LETTERS = "abcdefghjkmnpqrstvwxyz23456789";

/** "live-7k3mq9": made here, not typed, so a tag can never carry a person's name. */
export function newTag(channel: TagChannel): string {
  return `${TAG_PREFIX[channel]}-${[...randomBytes(6)].map((b) => LETTERS[b % LETTERS.length]).join("")}`;
}

export type CreateTagResult = { ok: true; tag: string } | { ok: false; error: string };

export async function createTag(db: Database, input: { label: unknown; channel: unknown; platform: unknown; actorUserId: string }): Promise<CreateTagResult> {
  const label = String(input.label ?? "").trim().replace(/\s+/g, " ");
  if (label.length < 2 || label.length > 80) return { ok: false, error: "Give the link a name, 2 to 80 characters. Only you see it." };
  const channel = input.channel;
  if (!isTagChannel(channel)) return { ok: false, error: "Pick what the link is for." };
  const platform = String(input.platform ?? "");
  if (platform && !isPlatform(platform)) return { ok: false, error: "Pick a platform from the list." };
  return db.transaction(async (tx) => {
    for (let i = 0; i < 5; i++) {
      const [made] = await tx
        .insert(sourceTags)
        .values({ tag: newTag(channel), label, channel, platform: isPlatform(platform) ? platform : null, createdBy: input.actorUserId })
        .onConflictDoNothing()
        .returning({ tag: sourceTags.tag });
      if (!made) continue;
      await tx.insert(auditLogs).values({ actorUserId: input.actorUserId, action: "source_tag.created", entityType: "source_tag", entityId: made.tag, metadata: { label, channel, platform: platform || null } });
      return { ok: true as const, tag: made.tag };
    }
    return { ok: false as const, error: "Could not make a link. Try again." };
  });
}

export async function setTagActive(db: Database, tag: string, active: boolean, actorUserId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(sourceTags).set({ active }).where(eq(sourceTags.tag, tag)).returning({ tag: sourceTags.tag });
    if (!row) return false;
    await tx.insert(auditLogs).values({ actorUserId, action: active ? "source_tag.enabled" : "source_tag.disabled", entityType: "source_tag", entityId: tag });
    return true;
  });
}
