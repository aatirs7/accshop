import { and, eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { connectorGrants, connectorPreviews } from "@/lib/db/schema";
import type { Db } from "@/lib/purchasing/store";
import { care, type CareEntry } from "./care";
import { completed, type CompletedEntry } from "./completed";
import { desk, type DeskEntry } from "./desk";
import { ConnectorError, type Kind, type Run, type Saved } from "./kit";
import { purchasing, type PurchasingEntry } from "./purchasing";
import { PREVIEW_MS, canonical, hash, isSecret, newSecret, type Group } from "./rules";
import { sales, type SalesEntry } from "./sales";
import { steps, type StepEntry } from "./steps";
import { clearOldPreviews, connectorAudit, ownerStands, switchedOn, type Grant } from "./store";

export { ConnectorError } from "./kit";
export { MOVES_NO_MONEY } from "./purchasing";

/**
 * The one way the owner's assistant can save anything, whatever the entry.
 *
 * A preview is a real save inside a transaction that is then rolled back, so
 * the totals shown are the ones saving produces. Confirming does the same work
 * again and keeps it only when both the records it starts from and the totals
 * it ends on are the ones the owner was shown.
 */
export type Entry = PurchasingEntry | StepEntry | DeskEntry | SalesEntry | CompletedEntry | CareEntry;

type AnyKind = Kind<{ action: string }, unknown, Record<string, unknown>>;
const kind = (k: unknown) => k as AnyKind;
const KINDS: Record<Entry["action"], AnyKind> = {
  purchase_order: kind(purchasing),
  delivery: kind(purchasing),
  payment: kind(purchasing),
  reversal: kind(purchasing),
  order_placed: kind(steps),
  order_cancelled: kind(steps),
  unit_outcome: kind(steps),
  sale_source: kind(desk),
  note: kind(desk),
  stock_alert: kind(desk),
  manual_sale: kind(sales),
  bulk_sale: kind(sales),
  sale_correction: kind(sales),
  account_cost: kind(sales),
  account_delivery: kind(completed),
  order_payment: kind(completed),
  claim_review: kind(care),
  stock_rejection: kind(care),
};
const kindOf = (action: string): AnyKind => {
  if (!Object.hasOwn(KINDS, action)) throw new ConnectorError("That preview was not found. Prepare the entry again.");
  return KINDS[action as Entry["action"]];
};

const STALE = "The records changed after this preview was made, so nothing was saved. Prepare it again and show the owner the new totals.";
const READ_ONLY = "This connection can only read. The owner can connect again and allow confirmed entries.";
/** Checked when a preview is made and again, on the locked connection, when it is saved. */
function allowed(g: { write: boolean; groups: string[] }, needs: "write" | Group) {
  if (needs === "write" ? g.write : g.groups.includes(needs)) return;
  throw new ConnectorError(needs === "write" ? READ_ONLY : "The owner has not switched this on for this app. It is in the shop admin under More, ChatGPT connection.");
}

type Done = Run<unknown, Record<string, unknown>> & { fingerprint: string; outcome: string };

/** The one path both a preview and a save take. `expected` stops it before anything is written. */
async function run(tx: Db, e: Entry, userId: string, key: string, expected?: { fingerprint: string; outcome: string }): Promise<Done> {
  const k = kindOf(e.action);
  const subject = await k.open(tx, e);
  const print = hash(canonical(await k.state(tx, e, subject)));
  if (expected && expected.fingerprint !== print) throw new ConnectorError(STALE);
  const before = await k.totals(tx, subject, null, e);
  const saved: Saved = await k.apply(tx, e, subject, userId, key);
  const after = await k.totals(tx, subject, saved, e);
  const outcome = hash(canonical({ after, reference: saved.reference ?? null }));
  if (expected && expected.outcome !== outcome) throw new ConnectorError(STALE);
  return { fingerprint: print, outcome, before, after, saved, subject };
}

class RolledBack extends Error {
  constructor(readonly result: Done) {
    super("rolled back");
  }
}
async function dryRun(db: Database, e: Entry, userId: string, key: string): Promise<Done> {
  try {
    await db.transaction(async (tx) => {
      throw new RolledBack(await run(tx, e, userId, key));
    });
  } catch (err) {
    if (err instanceof RolledBack) return err.result;
    throw err;
  }
  throw new Error("unreachable");
}

const keyFor = (previewId: string) => `connector:${hash(previewId)}`;

/** Works an entry out and keeps only the preview. */
export async function prepare(db: Database, grant: Grant, e: Entry, now: Date) {
  allowed(grant, kindOf(e.action).needs);
  const id = newSecret("accshopp_preview");
  const r = await dryRun(db, e, grant.userId, keyFor(id));
  const expiresAt = new Date(now.getTime() + PREVIEW_MS);
  const preview = await kindOf(e.action).describe(db, e, r);
  await clearOldPreviews(db, now);
  await db.insert(connectorPreviews).values({ id, grantId: grant.id, userId: grant.userId, action: e.action, input: e, fingerprint: r.fingerprint, outcome: r.outcome, expiresAt, createdAt: now });
  return {
    saved: false,
    preview,
    before: r.before,
    after: r.after,
    preview_id: id,
    expires_at: expiresAt.toISOString(),
    next: "Nothing is saved yet. Show the owner every preview line. Call confirm_entry only after they say yes to this exact preview.",
  };
}

/** Saves one preview, once. Everything is checked again inside the transaction that saves it. */
export async function confirm(db: Database, grant: Grant, previewId: string, now: Date): Promise<Record<string, unknown>> {
  if (!isSecret("accshopp_preview", previewId)) throw new ConnectorError("That preview was not found. Prepare the entry again.");
  return db.transaction(async (tx) => {
    // Held until the end: switching off or disconnecting waits for this save, and nothing is saved after either.
    if (!(await switchedOn(tx, true))) throw new ConnectorError("The connection is switched off. Nothing was saved.");
    const [g] = await tx.select({ write: connectorGrants.write, groups: connectorGrants.groups }).from(connectorGrants).where(and(eq(connectorGrants.id, grant.id), eq(connectorGrants.userId, grant.userId))).for("key share");
    if (!g || !(await ownerStands(tx, grant.userId, now, true))) throw new ConnectorError("This app is no longer connected. Nothing was saved.");
    if (!g.write && !g.groups.length) throw new ConnectorError(READ_ONLY);
    const [p] = await tx
      .select()
      .from(connectorPreviews)
      .where(and(eq(connectorPreviews.id, previewId), eq(connectorPreviews.grantId, grant.id), eq(connectorPreviews.userId, grant.userId)))
      .for("update");
    if (!p) throw new ConnectorError("That preview was not found. Prepare the entry again.");
    const k = kindOf(p.action);
    allowed(g, k.needs);
    if (p.confirmedAt) return { ...p.receipt, note: "This was already saved. Nothing was added twice." };
    if (p.expiresAt <= now) throw new ConnectorError("That preview is older than 10 minutes. Nothing was saved. Prepare the entry again.");

    const r = await run(tx, p.input as Entry, grant.userId, keyFor(p.id), { fingerprint: p.fingerprint, outcome: p.outcome });
    for (const a of r.saved.audits) {
      await connectorAudit(tx, { userId: grant.userId, action: a.action, entityType: a.entityType, entityId: a.entityId, metadata: { ...a.metadata, app: grant.app, previewKey: keyFor(p.id) } });
    }
    const receipt = {
      saved: true,
      saved_at: now.toISOString(),
      entries: r.saved.ids,
      ...(r.saved.reference ? { order: r.saved.reference } : {}),
      before: r.before,
      after: r.after,
      ...k.receipt?.(p.input as Entry),
    };
    await tx.update(connectorPreviews).set({ confirmedAt: now, receipt }).where(eq(connectorPreviews.id, p.id));
    return receipt;
  });
}