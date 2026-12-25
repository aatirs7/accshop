import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountDeliveries,
  accountDeliveryUnits,
  accountSlots,
  bulkSales,
  deliverables,
  manualOrders,
  orders,
  replacements,
  stockAccounts,
  stockAssignments,
  suppliers,
  warrantyClaims,
} from "@/lib/db/schema";
import { WARRANTY_DAYS, sameShopDay } from "@/lib/orders/status";

/**
 * Release 2 of Inventory and Suppliers: approved stock goes into account
 * slots on orders. Every function here takes the database (or a
 * transaction) so the rules can be tested on PGlite.
 *
 * Nothing here sends email or tells anyone anything. Delivery stays a
 * manual admin action.
 */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

export type SlotKind = "retail" | "manual" | "bulk";
export type Slot = typeof accountSlots.$inferSelect;
export type SlotResult = { ok: true; slotId: string; already?: boolean } | { ok: false; error: string };

/**
 * Orders created from this moment on (release 2) run the warranty per
 * account: 14 days from when that account reached its recipient. Older
 * orders keep the order-level warranty they always had.
 */
export const PER_ACCOUNT_WARRANTY_FROM = new Date("2026-12-17T22:00:00Z");

export function perAccountWarranty(parentCreatedAt: Date): boolean {
  return parentCreatedAt.getTime() >= PER_ACCOUNT_WARRANTY_FROM.getTime();
}

/** Warranty end for one account; replacements keep the original's end. */
export function warrantyEndsAt(start: Date | null): Date | null {
  return start ? new Date(start.getTime() + WARRANTY_DAYS * 86_400_000) : null;
}

/**
 * Site accounts whose cost is not already charged through the replacements
 * ledger. Reporting adds this to its cost sum so a replacement's actual cost
 * counts once. Older rows never match, so past figures don't move.
 */
export const notChargedAsReplacement = sql`not exists (
  select 1 from ${accountSlots} s
  inner join ${replacements} r on r.slot_id = s.id
  where s.deliverable_id = ${deliverables.id}
)`;

/** A refusal thrown inside a transaction so everything in it rolls back. */
class Refusal extends Error {}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** "d:<deliverableId>" for a site order account, "s:<slotId>" otherwise. */
export type SlotRef = { deliverableId: string } | { slotId: string };

export function parseSlotRef(ref: string): SlotRef | null {
  const [k, id] = [ref.slice(0, 2), ref.slice(2)];
  if (!id || id.length > 64) return null;
  if (k === "d:") return { deliverableId: id };
  if (k === "s:") return { slotId: id };
  return null;
}

/** The slot of a site-order account, made on first use. */
async function retailSlot(tx: Tx, deliverableId: string): Promise<Slot> {
  const [d] = await tx
    .select({ id: deliverables.id, orderId: deliverables.orderId, replaces: deliverables.replacesDeliverableId })
    .from(deliverables)
    .where(eq(deliverables.id, deliverableId))
    .for("update");
  if (!d) throw new Refusal("That account is no longer on the order.");
  const [found] = await tx.select().from(accountSlots).where(eq(accountSlots.deliverableId, deliverableId));
  if (found) return found;

  let replacesSlotId: string | null = null;
  if (d.replaces) replacesSlotId = (await retailSlot(tx, d.replaces)).id;
  const [made] = await tx
    .insert(accountSlots)
    .values({ kind: "retail", deliverableId, replacesSlotId })
    .onConflictDoNothing()
    .returning();
  if (made) return made;
  const [again] = await tx.select().from(accountSlots).where(eq(accountSlots.deliverableId, deliverableId));
  if (again) return again;
  // The original already has a different replacement on file.
  throw new Refusal("The original account already had its one replacement.");
}

/** Finds (or, for a site order account, makes) the slot and locks it. */
export async function resolveSlot(tx: Tx, ref: SlotRef): Promise<Slot> {
  if ("deliverableId" in ref) return retailSlot(tx, ref.deliverableId);
  const [s] = await tx
    .select()
    .from(accountSlots)
    .where(eq(accountSlots.id, ref.slotId))
    .for("update");
  if (!s) throw new Refusal("That account slot no longer exists.");
  return s;
}

/** When this slot's account reached its recipient, wherever that is kept. */
async function deliveredAtOf(tx: Db, slot: Slot): Promise<Date | null> {
  if (!slot.deliverableId) return slot.deliveredAt;
  const [d] = await tx
    .select({ at: deliverables.deliveredAt, status: deliverables.status })
    .from(deliverables)
    .where(eq(deliverables.id, slot.deliverableId));
  return d?.at ?? null;
}

/**
 * Where the payment stands when this slot sits on a bulk order made from a
 * wholesale payment link. Null for every other slot (site orders, manual
 * orders and bulk orders typed in by hand), which behave as they always did.
 */
async function linkPaymentStatus(tx: Db, slot: Pick<Slot, "bulkSaleId">): Promise<string | null> {
  if (!slot.bulkSaleId) return null;
  const [b] = await tx
    .select({ status: bulkSales.paymentStatus })
    .from(bulkSales)
    .where(eq(bulkSales.id, slot.bulkSaleId));
  return b?.status ?? null;
}

export const NOT_PAID_DELIVERY_REFUSAL =
  "This bulk order is not paid yet, so no account can be marked delivered. If this unit was already handed over, use Record a unit already delivered.";

/**
 * Claims one approved, unused stock account for a slot, inside the caller's
 * transaction. The stock row is taken with a conditional UPDATE, so two
 * requests racing for it cannot both win, and the slot is filled with a
 * conditional UPDATE, so it cannot take two accounts. When the slot is a
 * replacement, its actual cost is charged once to the replacements ledger.
 */
export async function assignInTx(
  tx: Tx,
  slot: Slot,
  input: { stockAccountId: string; actorUserId: string | null; idempotencyKey?: string | null; note?: string | null },
) {
  if (slot.stockAccountId === input.stockAccountId) return { already: true };
  if (slot.stockAccountId) throw new Refusal("This account slot already has a stock account. Unassign it first.");
  if (await deliveredAtOf(tx, slot)) throw new Refusal("This account was already delivered.");
  // Stock can be held for a payment link order that is still open. A
  // cancelled or expired one takes no new stock.
  const linkStatus = await linkPaymentStatus(tx, slot);
  if (linkStatus === "cancelled" || linkStatus === "expired") {
    throw new Refusal(`This bulk order's payment link is ${linkStatus}, so stock can't be held for it.`);
  }
  if (slot.deliverableId) {
    const [d] = await tx
      .select({ status: deliverables.status, payment: orders.paymentStatus })
      .from(deliverables)
      .innerJoin(orders, eq(orders.id, deliverables.orderId))
      .where(eq(deliverables.id, slot.deliverableId));
    if (d?.status === "replaced") throw new Refusal("This account was replaced.");
    if (d && d.payment !== "paid") throw new Refusal("This order isn't paid, so no stock can be put on it.");
  }

  const [stock] = await tx
    .update(stockAccounts)
    .set({ used: true, usedByDeliverableId: slot.deliverableId ?? null })
    .where(
      and(
        eq(stockAccounts.id, input.stockAccountId),
        eq(stockAccounts.reviewStatus, "approved"),
        eq(stockAccounts.used, false),
      ),
    )
    .returning({ id: stockAccounts.id, supplierId: stockAccounts.supplierId, unitCostCents: stockAccounts.unitCostCents });
  if (!stock) throw new Refusal("That stock account is no longer available.");

  let cost = stock.unitCostCents;
  if (cost == null) {
    const [sup] = await tx
      .select({ c: suppliers.defaultCostCents })
      .from(suppliers)
      .where(eq(suppliers.id, stock.supplierId));
    cost = sup?.c ?? null;
  }
  if (cost == null) {
    throw new Refusal("Set this stock account's unit cost (or the supplier's default cost) first.");
  }

  const now = new Date();
  const [filled] = await tx
    .update(accountSlots)
    .set({
      stockAccountId: stock.id,
      supplierId: stock.supplierId,
      unitCostCents: cost,
      assignedAt: now,
      assignedBy: input.actorUserId,
    })
    .where(and(eq(accountSlots.id, slot.id), isNull(accountSlots.stockAccountId)))
    .returning({ id: accountSlots.id });
  if (!filled) throw new Refusal("This account slot was just filled by another request.");

  if (slot.deliverableId) {
    await tx
      .update(deliverables)
      .set({ supplierId: stock.supplierId, costCents: cost })
      .where(eq(deliverables.id, slot.deliverableId));
  }

  await tx.insert(stockAssignments).values({
    slotId: slot.id,
    stockAccountId: stock.id,
    action: "assign",
    supplierId: stock.supplierId,
    costCents: cost,
    actorUserId: input.actorUserId,
    idempotencyKey: input.idempotencyKey || null,
  });

  if (slot.replacesSlotId) {
    await tx.insert(replacements).values({
      accounts: 1,
      costCents: cost,
      replacedAt: now,
      slotId: slot.id,
      stockAccountId: stock.id,
      notes: input.note || "Replacement from inventory",
      createdBy: input.actorUserId,
    });
  }
  return { already: false };
}

/** Was this exact request already carried out? */
async function priorRequest(db: Db, key: string | null | undefined) {
  if (!key) return null;
  const [row] = await db
    .select({ slotId: stockAssignments.slotId, stockAccountId: stockAssignments.stockAccountId })
    .from(stockAssignments)
    .where(eq(stockAssignments.idempotencyKey, key));
  return row ?? null;
}

async function runRefusable(db: Database | Tx, key: string | null | undefined, work: (tx: Tx) => Promise<SlotResult>): Promise<SlotResult> {
  const prior = await priorRequest(db, key);
  if (prior) return { ok: true, slotId: prior.slotId, already: true };
  try {
    return await db.transaction(work);
  } catch (err) {
    // A retry of the same request that lost the race to itself.
    const again = await priorRequest(db, key);
    if (again) return { ok: true, slotId: again.slotId, already: true };
    if (err instanceof Refusal) return { ok: false, error: err.message };
    if (isUniqueViolation(err)) return { ok: false, error: "Someone else just changed this. Refresh and try again." };
    throw err;
  }
}

/** One-click assign of an approved stock account to an account slot. */
export async function assignStock(
  db: Database,
  input: { ref: SlotRef; stockAccountId: string; actorUserId: string | null; idempotencyKey?: string | null },
): Promise<SlotResult> {
  return runRefusable(db, input.idempotencyKey, async (tx) => {
    const slot = await resolveSlot(tx, input.ref);
    const r = await assignInTx(tx, slot, input);
    return { ok: true, slotId: slot.id, already: r.already };
  });
}

/**
 * Takes the stock account back off an undelivered slot and returns it to
 * available stock. A replacement charge for that slot is withdrawn, since
 * the account it paid for was not used.
 */
export async function unassignStock(
  db: Database,
  input: { ref: SlotRef; actorUserId: string | null },
): Promise<SlotResult> {
  return runRefusable(db, null, async (tx) => {
    const slot = await resolveSlot(tx, input.ref);
    await unassignInTx(tx, slot, input.actorUserId);
    return { ok: true, slotId: slot.id };
  });
}

/** In an account delivery whose email went out, or may have. */
async function deliveryInFlight(tx: Tx, deliverableId: string): Promise<boolean> {
  const [u] = await tx
    .select({ id: accountDeliveryUnits.id })
    .from(accountDeliveryUnits)
    .innerJoin(accountDeliveries, eq(accountDeliveries.id, accountDeliveryUnits.deliveryId))
    .where(and(eq(accountDeliveryUnits.deliverableId, deliverableId), eq(accountDeliveryUnits.active, true), inArray(accountDeliveries.state, ["sending", "uncertain"])));
  return Boolean(u);
}

/** The unassign itself, inside the caller's transaction. Throws a refusal. */
export async function unassignInTx(tx: Tx, slot: Slot, actorUserId: string | null): Promise<void> {
  if (!slot.stockAccountId) throw new Refusal("No stock account is assigned here.");
  if (await deliveredAtOf(tx, slot)) throw new Refusal("This account was already delivered, so it stays assigned.");
  // Its private link may be with the buyer already. Settle that email first.
  if (slot.deliverableId && (await deliveryInFlight(tx, slot.deliverableId))) {
    throw new Refusal("This account is in a delivery that isn't settled yet. Settle that delivery on the order first.");
  }
  const stockId = slot.stockAccountId;
  await tx
    .update(accountSlots)
    .set({ stockAccountId: null, supplierId: null, unitCostCents: null, assignedAt: null, assignedBy: null })
    .where(eq(accountSlots.id, slot.id));
  await tx
    .update(stockAccounts)
    .set({ used: false, usedByDeliverableId: null })
    .where(and(eq(stockAccounts.id, stockId), eq(stockAccounts.used, true)));
  if (slot.deliverableId) {
    await tx
      .update(deliverables)
      .set({ supplierId: null, costCents: null })
      .where(eq(deliverables.id, slot.deliverableId));
  }
  await tx.insert(stockAssignments).values({
    slotId: slot.id,
    stockAccountId: stockId,
    action: "unassign",
    actorUserId,
  });
  await tx.delete(replacements).where(eq(replacements.slotId, slot.id));
}

/**
 * Records that one account reached its recipient at `at`. For site orders
 * this is the deliverable; once every live account on the order is
 * delivered, the order is marked delivered too. Partial deliveries are fine.
 */
export async function markAccountDelivered(
  db: Database | Tx,
  input: { ref: SlotRef; at: Date },
): Promise<SlotResult> {
  return runRefusable(db, null, async (tx) => {
    // Saving the same New York day again is a true no-op: the exact stored
    // moment, and the warranty end that runs from it, stay as they are.
    const current =
      "deliverableId" in input.ref
        ? (
            await tx
              .select({ at: deliverables.deliveredAt, status: deliverables.status })
              .from(deliverables)
              .where(eq(deliverables.id, input.ref.deliverableId))
          )[0]
        : (await tx.select({ at: accountSlots.deliveredAt }).from(accountSlots).where(eq(accountSlots.id, input.ref.slotId)))[0];
    if (current?.at && sameShopDay(current.at, input.at) && (!("status" in current) || current.status === "delivered")) {
      return { ok: true, slotId: "slotId" in input.ref ? input.ref.slotId : "", already: true };
    }
    if ("deliverableId" in input.ref) {
      const [d] = await tx
        .update(deliverables)
        .set({ status: "delivered", deliveredAt: input.at })
        .where(
          and(
            eq(deliverables.id, input.ref.deliverableId),
            inArray(deliverables.status, ["pending", "ready", "delivered"]),
          ),
        )
        .returning({ orderId: deliverables.orderId });
      if (!d) throw new Refusal("This account can't be marked delivered.");
      // The last two accounts marked at the same moment must not each see the other as still open.
      await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, d.orderId)).for("update");
      const open = await tx
        .select({ id: deliverables.id })
        .from(deliverables)
        .where(and(eq(deliverables.orderId, d.orderId), inArray(deliverables.status, ["pending", "ready"])));
      if (open.length === 0) {
        await tx
          .update(orders)
          .set({ fulfillmentStatus: "delivered", deliveredAt: sql`coalesce(${orders.deliveredAt}, ${input.at})` })
          .where(eq(orders.id, d.orderId));
      }
      return { ok: true, slotId: "" };
    }
    // A payment link order hands nothing over until it is paid. The one
    // way round is the audited exception in src/lib/wholesale/store.ts.
    const [target] = await tx
      .select({ bulkSaleId: accountSlots.bulkSaleId })
      .from(accountSlots)
      .where(eq(accountSlots.id, input.ref.slotId))
      .for("update");
    if (!target) throw new Refusal("That account slot no longer exists.");
    const linkStatus = await linkPaymentStatus(tx, target);
    if (linkStatus && linkStatus !== "paid") throw new Refusal(NOT_PAID_DELIVERY_REFUSAL);
    const [s] = await tx
      .update(accountSlots)
      .set({ deliveredAt: input.at })
      .where(eq(accountSlots.id, input.ref.slotId))
      .returning({ id: accountSlots.id });
    if (!s) throw new Refusal("That account slot no longer exists.");
    return { ok: true, slotId: s.id };
  });
}

/**
 * Replaces a delivered account with an approved stock account, in one
 * transaction: a new slot (and, on site orders, a new account row) linked to
 * the original, the stock assigned, and the actual cost charged once. One
 * replacement per account, and a replacement can't itself be replaced. The
 * replacement keeps the original's warranty end; nothing resets it.
 */
export async function recordReplacement(
  db: Database,
  input: {
    original: SlotRef;
    stockAccountId: string;
    actorUserId: string | null;
    idempotencyKey?: string | null;
    note?: string | null;
  },
): Promise<SlotResult> {
  return runRefusable(db, input.idempotencyKey, async (tx) => {
    const orig = await resolveSlot(tx, input.original);
    const linkStatus = await linkPaymentStatus(tx, orig);
    if (linkStatus && linkStatus !== "paid") {
      throw new Refusal("This bulk order is not paid yet, so no replacement can be given on it.");
    }
    if (orig.replacesSlotId) throw new Refusal("This account is already a replacement. One replacement per account.");
    const [taken] = await tx
      .select({ id: accountSlots.id })
      .from(accountSlots)
      .where(eq(accountSlots.replacesSlotId, orig.id));
    if (taken) throw new Refusal("This account already had its one replacement.");
    if (!(await deliveredAtOf(tx, orig))) throw new Refusal("Only a delivered account can be replaced.");

    let slot: Slot;
    if (orig.deliverableId) {
      const [od] = await tx.select().from(deliverables).where(eq(deliverables.id, orig.deliverableId));
      const [byClaim] = await tx
        .select({ id: deliverables.id })
        .from(deliverables)
        .where(eq(deliverables.replacesDeliverableId, orig.deliverableId));
      if (byClaim) throw new Refusal("This account already had its one replacement (from a claim). Assign stock to it on the order instead.");
      const [nd] = await tx
        .insert(deliverables)
        .values({ orderId: od.orderId, status: "pending", replacesDeliverableId: od.id })
        .returning({ id: deliverables.id });
      await tx.update(deliverables).set({ status: "replaced" }).where(eq(deliverables.id, od.id));
      [slot] = await tx
        .insert(accountSlots)
        .values({ kind: "retail", deliverableId: nd.id, replacesSlotId: orig.id })
        .returning();
    } else {
      const parent = orig.manualOrderId ? eq(accountSlots.manualOrderId, orig.manualOrderId) : eq(accountSlots.bulkSaleId, orig.bulkSaleId!);
      const [{ top }] = await tx.select({ top: max(accountSlots.position) }).from(accountSlots).where(parent);
      [slot] = await tx
        .insert(accountSlots)
        .values({
          kind: orig.kind,
          manualOrderId: orig.manualOrderId,
          bulkSaleId: orig.bulkSaleId,
          position: (top ?? 0) + 1,
          recipient: orig.recipient,
          replacesSlotId: orig.id,
        })
        .returning();
    }
    await assignInTx(tx, slot, { ...input, note: input.note || "Replacement from inventory" });
    return { ok: true, slotId: slot.id };
  });
}

/**
 * The claim path: approving a claim as "replaced". If the account was
 * already replaced from the Overview, the claim is linked to that
 * replacement and nothing new is made or charged. The charge itself is made
 * when stock is assigned to the replacement account.
 */
export async function replaceForClaim(
  tx: Tx,
  claim: { deliverableId: string; orderId: string },
): Promise<{ replacementDeliverableId: string; created: boolean }> {
  const [orig] = await tx
    .select()
    .from(deliverables)
    .where(eq(deliverables.id, claim.deliverableId))
    .for("update");
  if (!orig) throw new Refusal("That account is no longer on the order.");
  if (orig.replacesDeliverableId) {
    throw new Refusal("This account is already a replacement. One replacement per account.");
  }
  const [existing] = await tx
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(eq(deliverables.replacesDeliverableId, orig.id))
    .orderBy(asc(deliverables.createdAt))
    .limit(1);
  if (existing) return { replacementDeliverableId: existing.id, created: false };
  const [nd] = await tx
    .insert(deliverables)
    .values({ orderId: claim.orderId, status: "pending", replacesDeliverableId: orig.id })
    .returning({ id: deliverables.id });
  await tx.update(deliverables).set({ status: "replaced" }).where(eq(deliverables.id, orig.id));
  return { replacementDeliverableId: nd.id, created: true };
}

export { Refusal as SlotRefusal };

/** Makes slots 1..count on a manual or bulk order; existing ones are kept. */
export async function setUpSlots(
  db: Db,
  input: { kind: "manual" | "bulk"; parentId: string; count: number },
): Promise<{ ok: true; total: number } | { ok: false; error: string }> {
  const count = Math.floor(input.count);
  if (!(count >= 1 && count <= 500)) return { ok: false, error: "Pick between 1 and 500 accounts." };
  if (input.kind === "bulk") {
    const [b] = await db
      .select({ id: bulkSales.id, accounts: bulkSales.accounts, status: bulkSales.paymentStatus })
      .from(bulkSales)
      .where(eq(bulkSales.id, input.parentId));
    if (!b) return { ok: false, error: "That bulk order no longer exists." };
    // The quantity on a payment link order is locked with its price.
    if (b.status && count > b.accounts) {
      return { ok: false, error: `This order's payment link is for ${b.accounts} accounts, so it can't have more slots than that.` };
    }
  } else {
    const [m] = await db.select({ id: manualOrders.id }).from(manualOrders).where(eq(manualOrders.id, input.parentId));
    if (!m) return { ok: false, error: "That manual order no longer exists." };
  }
  const parentCol = input.kind === "bulk" ? "bulkSaleId" : "manualOrderId";
  await db
    .insert(accountSlots)
    .values(Array.from({ length: count }, (_, i) => ({ kind: input.kind, [parentCol]: input.parentId, position: i + 1 })))
    .onConflictDoNothing();
  const rows = await db
    .select({ id: accountSlots.id })
    .from(accountSlots)
    .where(eq(input.kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId, input.parentId));
  return { ok: true, total: rows.length };
}

export async function setSlotRecipient(db: Database, slotId: string, recipient: string) {
  const [s] = await db
    .update(accountSlots)
    .set({ recipient: recipient.trim().slice(0, 200) || null })
    .where(eq(accountSlots.id, slotId))
    .returning({ id: accountSlots.id });
  return Boolean(s);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type WarrantyView =
  | { tracked: false }
  | { tracked: true; endsAt: Date | null; fromOriginal: boolean };

/**
 * Warranty for one account. Per-account orders run 14 days from that
 * account's delivery; a replacement keeps the original's end. Older site
 * orders keep the order-level date; older manual and bulk orders had none.
 */
export function accountWarranty(input: {
  perAccount: boolean;
  deliveredAt: Date | null;
  originalDeliveredAt?: Date | null;
  isReplacement: boolean;
  orderDeliveredAt?: Date | null;
  kind: SlotKind;
}): WarrantyView {
  if (input.perAccount) {
    if (input.isReplacement) return { tracked: true, endsAt: warrantyEndsAt(input.originalDeliveredAt ?? null), fromOriginal: true };
    return { tracked: true, endsAt: warrantyEndsAt(input.deliveredAt), fromOriginal: false };
  }
  if (input.kind === "retail") return { tracked: true, endsAt: warrantyEndsAt(input.orderDeliveredAt ?? null), fromOriginal: false };
  return { tracked: false };
}

/** Slots on a manual or bulk order, with what's assigned to each. */
export async function slotsForParent(db: Database, kind: "manual" | "bulk", parentId: string) {
  return db
    .select({
      id: accountSlots.id,
      position: accountSlots.position,
      recipient: accountSlots.recipient,
      stockAccountId: accountSlots.stockAccountId,
      stockHint: stockAccounts.fingerprint,
      supplierName: suppliers.name,
      unitCostCents: accountSlots.unitCostCents,
      assignedAt: accountSlots.assignedAt,
      deliveredAt: accountSlots.deliveredAt,
      replacesSlotId: accountSlots.replacesSlotId,
    })
    .from(accountSlots)
    .leftJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
    .leftJoin(suppliers, eq(suppliers.id, accountSlots.supplierId))
    .where(eq(kind === "bulk" ? accountSlots.bulkSaleId : accountSlots.manualOrderId, parentId))
    .orderBy(asc(accountSlots.position));
}

/** Slots linked to these site-order accounts, keyed by deliverable id. */
export async function slotsForDeliverables(db: Database, deliverableIds: string[]) {
  if (!deliverableIds.length) return new Map<string, { id: string; stockAccountId: string | null; stockHint: string | null; unitCostCents: number | null; supplierName: string | null; replacesSlotId: string | null }>();
  const rows = await db
    .select({
      id: accountSlots.id,
      deliverableId: accountSlots.deliverableId,
      stockAccountId: accountSlots.stockAccountId,
      stockHint: stockAccounts.fingerprint,
      unitCostCents: accountSlots.unitCostCents,
      supplierName: suppliers.name,
      replacesSlotId: accountSlots.replacesSlotId,
    })
    .from(accountSlots)
    .leftJoin(stockAccounts, eq(stockAccounts.id, accountSlots.stockAccountId))
    .leftJoin(suppliers, eq(suppliers.id, accountSlots.supplierId))
    .where(inArray(accountSlots.deliverableId, deliverableIds));
  return new Map(rows.map(({ deliverableId, ...r }) => [deliverableId!, r]));
}

/** Approved stock not yet used, for the assign pickers. Never secrets. */
export async function availableStockOptions(db: Database, limit = 200) {
  const rows = await db
    .select({
      id: stockAccounts.id,
      hint: stockAccounts.fingerprint,
      unitCostCents: stockAccounts.unitCostCents,
      defaultCostCents: suppliers.defaultCostCents,
      supplierName: suppliers.name,
      productId: stockAccounts.productId,
    })
    .from(stockAccounts)
    .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
    .where(and(eq(stockAccounts.reviewStatus, "approved"), eq(stockAccounts.used, false)))
    .orderBy(asc(stockAccounts.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    hint: r.hint ?? "•••",
    supplierName: r.supplierName,
    productId: r.productId,
    costCents: r.unitCostCents ?? r.defaultCostCents,
  }));
}

/** Delivered accounts that can still take their one replacement. */
export async function replaceableAccounts(db: Database, sinceDays = 60) {
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const site = await db
    .select({
      id: deliverables.id,
      orderCode: orders.orderCode,
      deliveredAt: deliverables.deliveredAt,
    })
    .from(deliverables)
    .innerJoin(orders, eq(orders.id, deliverables.orderId))
    .where(
      and(
        eq(deliverables.status, "delivered"),
        isNull(deliverables.replacesDeliverableId),
        gte(deliverables.deliveredAt, since),
        sql`not exists (select 1 from ${deliverables} r where r.replaces_deliverable_id = ${deliverables.id})`,
      ),
    )
    .orderBy(desc(deliverables.deliveredAt))
    .limit(150);
  const other = await db
    .select({
      id: accountSlots.id,
      kind: accountSlots.kind,
      position: accountSlots.position,
      recipient: accountSlots.recipient,
      deliveredAt: accountSlots.deliveredAt,
      coach: bulkSales.coachName,
      customer: manualOrders.customerName,
    })
    .from(accountSlots)
    .leftJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .leftJoin(manualOrders, eq(manualOrders.id, accountSlots.manualOrderId))
    .where(
      and(
        isNotNull(accountSlots.deliveredAt),
        isNull(accountSlots.replacesSlotId),
        gte(accountSlots.deliveredAt, since),
        // A unit handed over on a payment link order that isn't paid can't be replaced yet.
        sql`(${bulkSales.paymentStatus} is null or ${bulkSales.paymentStatus} = 'paid')`,
        sql`not exists (select 1 from ${accountSlots} r where r.replaces_slot_id = ${accountSlots.id})`,
      ),
    )
    .orderBy(desc(accountSlots.deliveredAt))
    .limit(150);
  return { site, other };
}

/**
 * Older Overview replacement entries that may be the same event as a claim
 * replacement (within 3 days of each other). Shown for review only; the
 * stored costs are never changed.
 */
export async function suspectedDuplicateReplacements(db: Database) {
  return db
    .select({
      replacementId: replacements.id,
      replacedAt: replacements.replacedAt,
      accounts: replacements.accounts,
      costCents: replacements.costCents,
      notes: replacements.notes,
      claimId: warrantyClaims.id,
      claimResolvedAt: warrantyClaims.resolvedAt,
      orderCode: orders.orderCode,
      claimReplacementCostCents: deliverables.costCents,
    })
    .from(replacements)
    .innerJoin(
      warrantyClaims,
      and(
        eq(warrantyClaims.status, "replaced"),
        isNotNull(warrantyClaims.resolvedAt),
        sql`abs(extract(epoch from (${warrantyClaims.resolvedAt} - ${replacements.replacedAt}))) <= 3 * 86400`,
      ),
    )
    .innerJoin(orders, eq(orders.id, warrantyClaims.orderId))
    .leftJoin(deliverables, eq(deliverables.id, warrantyClaims.replacementDeliverableId))
    .where(and(isNull(replacements.slotId), isNull(replacements.dupReviewedAt)))
    .orderBy(desc(replacements.replacedAt))
    .limit(50);
}

export async function markDuplicateReviewed(db: Database, replacementId: string, userId: string | null) {
  const [r] = await db
    .update(replacements)
    .set({ dupReviewedAt: new Date(), dupReviewedBy: userId })
    .where(and(eq(replacements.id, replacementId), isNull(replacements.dupReviewedAt)))
    .returning({ id: replacements.id });
  return Boolean(r);
}

export async function setStockUnitCost(db: Database, stockId: string, cents: number) {
  const [r] = await db
    .update(stockAccounts)
    .set({ unitCostCents: cents })
    .where(and(eq(stockAccounts.id, stockId), eq(stockAccounts.used, false)))
    .returning({ id: stockAccounts.id });
  return Boolean(r);
}

/** Assign and unassign history for a slot, newest first. */
export async function slotHistory(db: Database, slotIds: string[]) {
  if (!slotIds.length) return [];
  return db
    .select({
      slotId: stockAssignments.slotId,
      action: stockAssignments.action,
      stockAccountId: stockAssignments.stockAccountId,
      costCents: stockAssignments.costCents,
      createdAt: stockAssignments.createdAt,
    })
    .from(stockAssignments)
    .where(inArray(stockAssignments.slotId, slotIds))
    .orderBy(desc(stockAssignments.createdAt));
}

/**
 * When a site-order account's warranty started. On per-account orders a
 * replacement keeps the original account's start, so replacing never
 * resets the 14 days. Older orders keep their current behaviour.
 */
export async function warrantyStartForDeliverable(
  db: Db,
  d: { deliveredAt: Date | null; replacesDeliverableId: string | null },
  orderCreatedAt: Date,
): Promise<Date | null> {
  if (!d.replacesDeliverableId || !perAccountWarranty(orderCreatedAt)) return d.deliveredAt;
  const [orig] = await db
    .select({ at: deliverables.deliveredAt })
    .from(deliverables)
    .where(eq(deliverables.id, d.replacesDeliverableId));
  return orig?.at ?? d.deliveredAt;
}
