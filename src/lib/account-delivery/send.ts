import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import { z } from "zod";
import type { Database } from "@/lib/db";
import { accountDeliveries, accountDeliveryLinks, accountDeliveryUnits, accountSlots, deliverables, orders, products, stockAccounts, users } from "@/lib/db/schema";
import { DEMO_EMAILS } from "@/lib/db/queries/demo-exclusion";
import type { SendOutcome } from "@/lib/email/resend";
import { SlotRefusal, accountWarranty, assignInTx, markAccountDelivered, perAccountWarranty, resolveSlot } from "@/lib/inventory/slots";
import { WARRANTY_DAYS } from "@/lib/orders/status";
import { hashToken } from "@/lib/portal/sessions";
import { LINK_MS, SAME_EMAIL_MS, SETTLE_MS, linkToken } from "./config";
import { buyerDetails } from "./fields";
import { accountsWord, deliveryEmail, warrantyLines, type DeliveryMail } from "./mail";

/**
 * Handing a paid site order's accounts to its buyer. The accounts, their
 * stock, costs and dates stay where they always were; this only records the
 * handover and sends a private link.
 *
 * The order of things is what keeps it safe. The delivery is saved as
 * "sending" first. Then the email goes out under a key of its own. Then the
 * answer is saved, and only a sent email marks the accounts delivered. If
 * anything stops in between, the saved record says so and the same email can
 * be tried again without reaching the buyer twice.
 *
 * Locks are always taken in this order: delivery, accounts, slots, order.
 */

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Mailer = (mail: { to: string; once: string } & ReturnType<typeof deliveryEmail>) => Promise<SendOutcome>;
type Delivery = typeof accountDeliveries.$inferSelect;
type Link = typeof accountDeliveryLinks.$inferSelect;
export type DeliverResult = { ok: true; deliveryId: string; state: Delivery["state"]; linkState: Link["sendState"] } | { ok: false; error: string };

const emailShape = z.string().trim().toLowerCase().email().max(254);

/** The address a delivery may go to, or why there is none. */
export function recipientOf(email: string | null | undefined): { ok: true; email: string } | { ok: false; error: string } {
  const p = emailShape.safeParse(email);
  if (!p.success) return { ok: false, error: "This order has no email address that can receive a delivery." };
  if (DEMO_EMAILS.includes(p.data)) return { ok: false, error: "This order belongs to a demo customer." };
  return { ok: true, email: p.data };
}

type UnitRow = { id: string; position: number; status: string; deliveredAt: Date | null; replacesId: string | null; originalDeliveredAt: Date | null; stockAccountId: string | null };

/** Every account on the order, numbered the way the order page numbers them. */
export async function unitsOf(db: Database | Tx, orderId: string): Promise<UnitRow[]> {
  const rows = await db
    .select({ id: deliverables.id, status: deliverables.status, deliveredAt: deliverables.deliveredAt, replacesId: deliverables.replacesDeliverableId, stockAccountId: accountSlots.stockAccountId })
    .from(deliverables)
    .leftJoin(accountSlots, eq(accountSlots.deliverableId, deliverables.id))
    .where(eq(deliverables.orderId, orderId))
    .orderBy(asc(deliverables.createdAt), asc(deliverables.id));
  const at = new Map(rows.map((r) => [r.id, r.deliveredAt]));
  return rows.map((r, i) => ({ ...r, position: i + 1, originalDeliveredAt: r.replacesId ? (at.get(r.replacesId) ?? null) : null }));
}

/** The dates an account has if it is handed over at `at`. A replacement keeps the original's. */
export function datesFor(u: Pick<UnitRow, "position" | "deliveredAt" | "replacesId" | "originalDeliveredAt">, order: { createdAt: Date; deliveredAt: Date | null }, at: Date) {
  const w = accountWarranty({
    perAccount: perAccountWarranty(order.createdAt),
    kind: "retail",
    deliveredAt: u.deliveredAt ?? at,
    originalDeliveredAt: u.originalDeliveredAt,
    isReplacement: Boolean(u.replacesId),
    orderDeliveredAt: order.deliveredAt ?? at,
  });
  const endsAt = w.tracked ? w.endsAt : null;
  return { position: u.position, startsAt: endsAt && new Date(endsAt.getTime() - WARRANTY_DAYS * 86_400_000), endsAt, fromOriginal: w.tracked && w.fromOriginal };
}

async function mailFor(tx: Tx, order: typeof orders.$inferSelect, units: UnitRow[], all: UnitRow[], at: Date, reissue: boolean): Promise<DeliveryMail> {
  const [product] = await tx.select({ name: products.name }).from(products).where(eq(products.id, order.productId));
  return {
    orderCode: order.orderCode,
    product: product?.name ?? "TikTok account",
    count: units.length,
    // Accounts still standing on the order: a replaced one is no longer one of the buyer's.
    total: all.filter((u) => u.status !== "replaced").length,
    reissue,
    warranty: warrantyLines(units.map((u) => datesFor(u, order, at))),
  };
}

const known = (err: unknown): { ok: false; error: string } => {
  if (err instanceof SlotRefusal) return { ok: false, error: err.message };
  const e = err as { code?: string; cause?: { code?: string } } | null;
  if (e?.code === "23505" || e?.cause?.code === "23505") return { ok: false, error: "Another delivery just started for this. Refresh to see where it stands." };
  if (e?.code === "40P01" || e?.cause?.code === "40P01") return { ok: false, error: "Someone else changed this at the same moment. Refresh and try again." };
  throw err;
};

/**
 * Reserves one stock account for each chosen account, all of them or none.
 * It is the assignment the order page always used, so the same stock can never
 * be given out twice. Accounts that already hold the chosen stock are left alone.
 */
export async function reserveUnits(db: Database, input: { orderId: string; picks: { deliverableId: string; stockAccountId: string }[]; actorUserId: string }): Promise<{ ok: true; assigned: { slotId: string; stockAccountId: string }[] } | { ok: false; error: string }> {
  const picks = [...input.picks].sort((a, b) => (a.deliverableId < b.deliverableId ? -1 : 1));
  if (!picks.length) return { ok: false, error: "Choose at least one account." };
  if (new Set(picks.map((p) => p.stockAccountId)).size !== picks.length || new Set(picks.map((p) => p.deliverableId)).size !== picks.length)
    return { ok: false, error: "The same stock account is chosen twice. Pick a different one for each." };
  try {
    return await db.transaction(async (tx) => {
      const [order] = await tx.select({ productId: orders.productId }).from(orders).where(eq(orders.id, input.orderId));
      const assigned = [];
      for (const p of picks) {
        const slot = await resolveSlot(tx, { deliverableId: p.deliverableId });
        const [d] = await tx.select({ orderId: deliverables.orderId }).from(deliverables).where(eq(deliverables.id, p.deliverableId));
        if (!order || d?.orderId !== input.orderId) throw new SlotRefusal("That account isn't on this order.");
        const [s] = await tx.select({ productId: stockAccounts.productId }).from(stockAccounts).where(eq(stockAccounts.id, p.stockAccountId));
        if (s && s.productId !== order.productId) throw new SlotRefusal("That stock account is a different product from the one that was bought.");
        const r = await assignInTx(tx, slot, { stockAccountId: p.stockAccountId, actorUserId: input.actorUserId });
        if (!r.already) assigned.push({ slotId: slot.id, stockAccountId: p.stockAccountId });
      }
      return { ok: true as const, assigned };
    });
  } catch (err) {
    return known(err);
  }
}

/** One press of Deliver. `units` and `recipient` are what the owner saw in the review; anything that moved since then stops it. */
export async function deliver(
  db: Database,
  send: Mailer,
  input: { orderId: string; units: { deliverableId: string; stockAccountId: string }[]; recipient: string; requestKey: string; actorUserId: string },
  now: () => Date = () => new Date(),
): Promise<DeliverResult> {
  const before = await byKey(db, input.requestKey, input.orderId);
  if (before) return before;
  const at = now();
  const linkId = ulid();
  let started: { delivery: Delivery; link: Link };
  try {
    started = await db.transaction(async (tx) => {
      const want = new Map(input.units.map((u) => [u.deliverableId, u.stockAccountId]));
      if (!want.size || want.size !== input.units.length) throw new SlotRefusal("Choose at least one account.");
      const { order, chosen, all, recipient } = await readyToSend(tx, input.orderId, want);
      if (recipient !== input.recipient.trim().toLowerCase()) throw new SlotRefusal("The email on this order changed since you reviewed it. Review it again.");
      const [delivery] = await tx.insert(accountDeliveries).values({ orderId: order.id, recipientEmail: recipient, requestKey: input.requestKey, handoverAt: at, createdBy: input.actorUserId, createdAt: at }).returning();
      await tx.insert(accountDeliveryUnits).values(chosen.map((u) => ({ deliveryId: delivery.id, deliverableId: u.id, stockAccountId: u.stockAccountId!, position: u.position })));
      const link = await newLink(tx, { id: linkId, deliveryId: delivery.id, purpose: "first", mail: await mailFor(tx, order, chosen, all, at, false), actorUserId: input.actorUserId, at });
      return { delivery, link };
    });
  } catch (err) {
    // The same press arriving twice: the other one is doing it.
    const twin = await byKey(db, input.requestKey, input.orderId);
    return twin ?? known(err);
  }
  return sendLink(db, send, started.delivery, started.link, now);
}

/** Paid, right buyer, and every account held, unspent and readable. Locks what it checks. */
async function readyToSend(tx: Tx, orderId: string, want: Map<string, string>, forDelivery?: string) {
  const ids = [...want.keys()];
  const locked = await tx.select({ id: deliverables.id }).from(deliverables).where(and(eq(deliverables.orderId, orderId), inArray(deliverables.id, ids))).orderBy(asc(deliverables.id)).for("update");
  if (locked.length !== ids.length) throw new SlotRefusal("One of those accounts isn't on this order any more. Refresh the page.");
  await tx.select({ id: accountSlots.id }).from(accountSlots).where(inArray(accountSlots.deliverableId, ids)).orderBy(asc(accountSlots.id)).for("update");
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("share");
  if (order.paymentStatus !== "paid") throw new SlotRefusal("This order isn't paid, so nothing can be delivered on it.");
  // On a wholesale order the email on file is the partner's, not the person the account is for.
  if (order.source === "partner") throw new SlotRefusal("This is a partner's wholesale order. Hand these accounts over by hand.");
  const [buyer] = await tx.select({ email: users.email }).from(users).where(eq(users.id, order.userId));
  const to = recipientOf(buyer?.email);
  if (!to.ok) throw new SlotRefusal(to.error);
  const all = await unitsOf(tx, orderId);
  const chosen = all.filter((u) => want.has(u.id));
  for (const u of chosen) {
    if (u.deliveredAt || !["pending", "ready"].includes(u.status)) throw new SlotRefusal(`Account ${u.position} was already handed over or replaced.`);
    if (!u.stockAccountId) throw new SlotRefusal(`Account ${u.position} has no stock account yet. Assign one from inventory first.`);
    if (u.stockAccountId !== want.get(u.id)) throw new SlotRefusal(`Account ${u.position} holds a different stock account than the one you reviewed. Review it again.`);
  }
  const busy = await tx
    .select({ deliverableId: accountDeliveryUnits.deliverableId, deliveryId: accountDeliveryUnits.deliveryId })
    .from(accountDeliveryUnits)
    .where(and(inArray(accountDeliveryUnits.deliverableId, ids), eq(accountDeliveryUnits.active, true)));
  if (busy.some((b) => b.deliveryId !== forDelivery)) throw new SlotRefusal("One of these accounts is already in another delivery on this order.");
  // A link to details nobody can open is worse than no link.
  const stock = await tx.select().from(stockAccounts).where(inArray(stockAccounts.id, [...want.values()]));
  for (const u of chosen) {
    const s = stock.find((x) => x.id === u.stockAccountId);
    try {
      if (!s) throw new Error();
      buyerDetails(s);
    } catch {
      throw new SlotRefusal(`The sign-in details of account ${u.position} are not complete or can't be read. Check that stock account in Inventory.`);
    }
  }
  return { order, chosen, all, recipient: to.email };
}

async function newLink(tx: Tx, v: { id: string; deliveryId: string; purpose: "first" | "reissue"; mail: DeliveryMail; actorUserId: string; at: Date }): Promise<Link> {
  const [link] = await tx
    .insert(accountDeliveryLinks)
    .values({ id: v.id, deliveryId: v.deliveryId, purpose: v.purpose, tokenHash: hashToken(linkToken(v.id)), mail: v.mail, lastTriedAt: v.at, expiresAt: new Date(v.at.getTime() + LINK_MS), createdBy: v.actorUserId, createdAt: v.at })
    .returning();
  return link;
}

async function byKey(db: Database, requestKey: string, orderId: string): Promise<DeliverResult | null> {
  const [d] = await db.select().from(accountDeliveries).where(eq(accountDeliveries.requestKey, requestKey));
  if (!d) return null;
  if (d.orderId !== orderId) return { ok: false, error: "Refresh the page and review it again." };
  return current(db, d.id);
}

async function current(db: Database, deliveryId: string): Promise<DeliverResult> {
  const [d] = await db.select().from(accountDeliveries).where(eq(accountDeliveries.id, deliveryId));
  const [l] = await db.select().from(accountDeliveryLinks).where(eq(accountDeliveryLinks.deliveryId, deliveryId)).orderBy(desc(accountDeliveryLinks.createdAt), desc(accountDeliveryLinks.id)).limit(1);
  return d && l ? { ok: true, deliveryId, state: d.state, linkState: l.sendState } : { ok: false, error: "That delivery isn't here any more." };
}

async function sendLink(db: Database, send: Mailer, delivery: Delivery, link: Link, now: () => Date): Promise<DeliverResult> {
  const outcome = await send({ to: delivery.recipientEmail, once: `account-delivery/${link.id}`, ...deliveryEmail(link.mail as DeliveryMail, link.id) });
  await db.transaction((tx) => settle(tx, link.id, outcome, now()));
  return current(db, delivery.id);
}

/**
 * Saves what became of a send. Running it twice changes nothing, and it never
 * takes back a "sent". Accounts get the date printed in their email, and only
 * where none is recorded yet.
 */
export async function settle(tx: Tx, linkId: string, outcome: SendOutcome, now: Date): Promise<void> {
  const [ref] = await tx.select({ deliveryId: accountDeliveryLinks.deliveryId }).from(accountDeliveryLinks).where(eq(accountDeliveryLinks.id, linkId));
  if (!ref) return;
  const [delivery] = await tx.select().from(accountDeliveries).where(eq(accountDeliveries.id, ref.deliveryId)).for("update");
  const [link] = await tx.select().from(accountDeliveryLinks).where(eq(accountDeliveryLinks.id, linkId));
  if (link.sendState === "sent" || link.sendState === "failed" || link.revokedAt) return;
  // A refused second try says nothing about the first one, which may have arrived.
  const state = outcome.state === "sent" ? "sent" : outcome.state === "refused" && link.attempts === 1 ? "failed" : "uncertain";
  await tx
    .update(accountDeliveryLinks)
    .set({
      sendState: state,
      providerId: outcome.state === "sent" ? outcome.id : null,
      error: outcome.state === "sent" ? null : outcome.error.slice(0, 80),
      ...(state === "failed" ? { revokedAt: now } : {}),
    })
    .where(eq(accountDeliveryLinks.id, linkId));
  if (link.purpose !== "first" || delivery.state === "sent" || delivery.state === "cancelled") return;
  await tx.update(accountDeliveries).set({ state, sentAt: state === "sent" ? now : null }).where(eq(accountDeliveries.id, delivery.id));
  if (state !== "sent") return;
  const units = await tx.select({ id: accountDeliveryUnits.deliverableId }).from(accountDeliveryUnits).where(eq(accountDeliveryUnits.deliveryId, delivery.id)).orderBy(asc(accountDeliveryUnits.deliverableId));
  // All of them before the order is touched, so the lock order above holds.
  await tx.select({ id: deliverables.id }).from(deliverables).where(inArray(deliverables.id, units.map((u) => u.id))).orderBy(asc(deliverables.id)).for("update");
  for (const u of units) {
    const [d] = await tx.select({ at: deliverables.deliveredAt, status: deliverables.status }).from(deliverables).where(eq(deliverables.id, u.id));
    if (!d || d.at || !["pending", "ready"].includes(d.status)) continue; // handed over by hand meanwhile: that date stands
    const r = await markAccountDelivered(tx, { ref: { deliverableId: u.id }, at: delivery.handoverAt });
    if (!r.ok) throw new Error(r.error);
  }
}

const stillSending = (l: Link, now: Date) => l.sendState === "sending" && now.getTime() - l.lastTriedAt.getTime() < SETTLE_MS;

/** Locks a delivery and hands back its newest link. */
async function open(tx: Tx, deliveryId: string) {
  const [delivery] = await tx.select().from(accountDeliveries).where(eq(accountDeliveries.id, deliveryId)).for("update");
  if (!delivery) throw new SlotRefusal("That delivery isn't here any more.");
  const [link] = await tx.select().from(accountDeliveryLinks).where(eq(accountDeliveryLinks.deliveryId, deliveryId)).orderBy(desc(accountDeliveryLinks.createdAt), desc(accountDeliveryLinks.id)).limit(1);
  return { delivery, link };
}

/** No clear answer came back: the very same email again. The provider knows its key, so the buyer gets it at most once. */
export async function tryAgain(db: Database, send: Mailer, deliveryId: string, now: () => Date = () => new Date()): Promise<DeliverResult> {
  const at = now();
  try {
    const r = await db.transaction(async (tx) => {
      const { delivery, link } = await open(tx, deliveryId);
      if (link.sendState === "sent") return null;
      if (stillSending(link, at)) throw new SlotRefusal("It is still being sent. Give it two minutes.");
      if (link.sendState === "failed") throw new SlotRefusal("That email was not sent. Send it again as a new one.");
      if (at.getTime() - link.createdAt.getTime() > SAME_EMAIL_MS) throw new SlotRefusal("It is too long ago to try the same email safely. Ask the buyer whether it arrived, then pick one of the two answers.");
      const [order] = await tx.select({ status: orders.paymentStatus }).from(orders).where(eq(orders.id, delivery.orderId));
      if (order.status !== "paid") throw new SlotRefusal("This order isn't paid any more, so nothing more is sent.");
      const [next] = await tx
        .update(accountDeliveryLinks)
        .set({ sendState: "sending", attempts: link.attempts + 1, lastTriedAt: at })
        .where(eq(accountDeliveryLinks.id, link.id))
        .returning();
      return { delivery, link: next };
    });
    return r ? sendLink(db, send, r.delivery, r.link, now) : current(db, deliveryId);
  } catch (err) {
    return known(err);
  }
}

/** The owner found out what happened to an unclear email. "arrived" settles it; "lost" ends that link so a new one can go. */
export async function resolveUnclear(db: Database, deliveryId: string, answer: "arrived" | "lost", now = new Date()): Promise<DeliverResult> {
  try {
    await db.transaction(async (tx) => {
      const { delivery, link } = await open(tx, deliveryId);
      if (link.sendState === "sent" || link.sendState === "failed") throw new SlotRefusal("This one is already settled. Refresh the page.");
      if (stillSending(link, now)) throw new SlotRefusal("It is still being sent. Give it two minutes.");
      if (answer === "arrived") return settle(tx, link.id, { state: "sent", id: null }, now);
      await tx.update(accountDeliveryLinks).set({ sendState: "failed", error: "marked_not_arrived", revokedAt: now }).where(eq(accountDeliveryLinks.id, link.id));
      if (link.purpose === "first") await tx.update(accountDeliveries).set({ state: "failed" }).where(eq(accountDeliveries.id, delivery.id));
    });
    return current(db, deliveryId);
  } catch (err) {
    return known(err);
  }
}

/** An email that surely did not go out: checked afresh and sent as a new one, with today as the handover. */
export async function sendAgain(db: Database, send: Mailer, deliveryId: string, actorUserId: string, now: () => Date = () => new Date()): Promise<DeliverResult> {
  const at = now();
  try {
    const r = await db.transaction(async (tx) => {
      const { delivery, link } = await open(tx, deliveryId);
      if (delivery.state !== "failed" || link.sendState !== "failed") throw new SlotRefusal("There is nothing to send again here. Refresh the page.");
      const units = await tx.select().from(accountDeliveryUnits).where(eq(accountDeliveryUnits.deliveryId, deliveryId));
      const { order, chosen, all, recipient } = await readyToSend(tx, delivery.orderId, new Map(units.map((u) => [u.deliverableId, u.stockAccountId])), deliveryId);
      const [next] = await tx.update(accountDeliveries).set({ state: "sending", handoverAt: at, recipientEmail: recipient }).where(eq(accountDeliveries.id, deliveryId)).returning();
      return { delivery: next, link: await newLink(tx, { id: ulid(), deliveryId, purpose: "first", mail: await mailFor(tx, order, chosen, all, at, false), actorUserId, at }) };
    });
    return sendLink(db, send, r.delivery, r.link, now);
  } catch (err) {
    return known(err);
  }
}

/** Gives up on an email that did not go out. The accounts keep their stock and can be delivered another way. */
export async function cancelDelivery(db: Database, deliveryId: string): Promise<DeliverResult> {
  try {
    await db.transaction(async (tx) => {
      const { delivery } = await open(tx, deliveryId);
      if (delivery.state !== "failed") throw new SlotRefusal("Only a delivery whose email did not go out can be cancelled.");
      await tx.update(accountDeliveries).set({ state: "cancelled" }).where(eq(accountDeliveries.id, deliveryId));
      await tx.update(accountDeliveryUnits).set({ active: false }).where(eq(accountDeliveryUnits.deliveryId, deliveryId));
    });
    return current(db, deliveryId);
  } catch (err) {
    return known(err);
  }
}

/** Ends the link that is out now. Nothing about the delivery or its dates changes. */
export async function endLink(db: Database, deliveryId: string, now = new Date()): Promise<DeliverResult> {
  try {
    await db.transaction(async (tx) => {
      const { delivery } = await open(tx, deliveryId);
      if (delivery.state !== "sent") throw new SlotRefusal("There is no delivered link to end here.");
      const ended = await tx.update(accountDeliveryLinks).set({ revokedAt: now }).where(and(eq(accountDeliveryLinks.deliveryId, deliveryId), isNull(accountDeliveryLinks.revokedAt))).returning({ id: accountDeliveryLinks.id });
      if (!ended.length) throw new SlotRefusal("The link was already ended.");
    });
    return current(db, deliveryId);
  } catch (err) {
    return known(err);
  }
}

/**
 * A new private link for a delivery that already happened. The old link stops
 * at that moment. The accounts, their stock, their handover date and their
 * warranty are not touched.
 */
export async function reissue(db: Database, send: Mailer, input: { deliveryId: string; recipient: string; actorUserId: string }, now: () => Date = () => new Date()): Promise<DeliverResult> {
  const at = now();
  try {
    const r = await db.transaction(async (tx) => {
      const { delivery, link } = await open(tx, input.deliveryId);
      if (delivery.state !== "sent") throw new SlotRefusal("Only a finished delivery can get a new link.");
      if (link.sendState === "sending" && stillSending(link, at)) throw new SlotRefusal("A new link is being sent right now.");
      if (at.getTime() - link.createdAt.getTime() < SETTLE_MS) throw new SlotRefusal("A link was sent less than two minutes ago. Give it a moment to arrive.");
      const units = await tx.select().from(accountDeliveryUnits).where(eq(accountDeliveryUnits.deliveryId, delivery.id));
      const [order] = await tx.select().from(orders).where(eq(orders.id, delivery.orderId)).for("share");
      if (order.paymentStatus !== "paid") throw new SlotRefusal("This order isn't paid any more, so no link can be sent.");
      const [buyer] = await tx.select({ email: users.email }).from(users).where(eq(users.id, order.userId));
      const to = recipientOf(buyer?.email);
      if (!to.ok) throw new SlotRefusal(to.error);
      if (to.email !== input.recipient.trim().toLowerCase()) throw new SlotRefusal("The email on this order changed. Refresh the page and check it.");
      const all = await unitsOf(tx, order.id);
      const mine = all.filter((u) => u.status === "delivered" && units.some((x) => x.deliverableId === u.id && x.stockAccountId === u.stockAccountId));
      if (!mine.length) throw new SlotRefusal(`The ${accountsWord(units.length)} in this delivery ${units.length === 1 ? "was" : "were"} replaced, so there is nothing to open. Send the replacement as its own delivery.`);
      await tx.update(accountDeliveryLinks).set({ revokedAt: at }).where(and(eq(accountDeliveryLinks.deliveryId, delivery.id), isNull(accountDeliveryLinks.revokedAt)));
      const [next] = await tx.update(accountDeliveries).set({ recipientEmail: to.email }).where(eq(accountDeliveries.id, delivery.id)).returning();
      return { delivery: next, link: await newLink(tx, { id: ulid(), deliveryId: delivery.id, purpose: "reissue", mail: await mailFor(tx, order, mine, all, delivery.handoverAt, true), actorUserId: input.actorUserId, at }) };
    });
    return sendLink(db, send, r.delivery, r.link, now);
  } catch (err) {
    return known(err);
  }
}

/** The deliveries on an order for the admin, newest first. Never a link. */
export async function deliveriesFor(db: Database, orderId: string) {
  const list = await db.select().from(accountDeliveries).where(eq(accountDeliveries.orderId, orderId)).orderBy(desc(accountDeliveries.createdAt));
  if (!list.length) return [];
  const ids = list.map((d) => d.id);
  const [units, links] = await Promise.all([
    db.select({ deliveryId: accountDeliveryUnits.deliveryId, deliverableId: accountDeliveryUnits.deliverableId, position: accountDeliveryUnits.position, active: accountDeliveryUnits.active }).from(accountDeliveryUnits).where(inArray(accountDeliveryUnits.deliveryId, ids)).orderBy(asc(accountDeliveryUnits.position)),
    db
      .select({ deliveryId: accountDeliveryLinks.deliveryId, purpose: accountDeliveryLinks.purpose, sendState: accountDeliveryLinks.sendState, arrival: accountDeliveryLinks.arrival, arrivalAt: accountDeliveryLinks.arrivalAt, error: accountDeliveryLinks.error, attempts: accountDeliveryLinks.attempts, lastTriedAt: accountDeliveryLinks.lastTriedAt, expiresAt: accountDeliveryLinks.expiresAt, revokedAt: accountDeliveryLinks.revokedAt, createdAt: accountDeliveryLinks.createdAt })
      .from(accountDeliveryLinks)
      .where(inArray(accountDeliveryLinks.deliveryId, ids))
      .orderBy(desc(accountDeliveryLinks.createdAt), desc(accountDeliveryLinks.id)),
  ]);
  return list.map((d) => ({ ...d, units: units.filter((u) => u.deliveryId === d.id), links: links.filter((l) => l.deliveryId === d.id) }));
}

/** How many of an order's accounts went out by private link. For the page anyone with the order code can open, so only numbers. */
export async function sentCounts(db: Database, orderId: string): Promise<{ sent: number; delivered: number; total: number } | null> {
  const sent = await db
    .select({ id: accountDeliveryUnits.deliverableId })
    .from(accountDeliveryUnits)
    .innerJoin(accountDeliveries, eq(accountDeliveries.id, accountDeliveryUnits.deliveryId))
    .where(and(eq(accountDeliveries.orderId, orderId), eq(accountDeliveries.state, "sent")));
  if (!sent.length) return null;
  const all = await db.select({ status: deliverables.status }).from(deliverables).where(eq(deliverables.orderId, orderId));
  const standing = all.filter((d) => d.status !== "replaced");
  return { sent: sent.length, delivered: standing.filter((d) => d.status === "delivered").length, total: standing.length };
}
