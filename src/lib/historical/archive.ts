import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { historicalDeliveries, historicalImports, partners } from "@/lib/db/schema";
import { WARRANTY_FAR_DAYS, type SheetRow } from "./sheet";
import { planArchive, type ArchiveStatus, type Blocker, type PlanRow, type WarrantyState } from "./plan";
import { contentHash, tabHash } from "./ticket";

/**
 * The historical delivery archive: old lines of the owner's sheet, for
 * reference only. This is the only code that reads or writes its two tables,
 * and it writes nothing else, the audit log included: who imported, undid or
 * confirmed something is kept on the archive's own rows. Nothing here knows
 * about orders, stock, units, money, students or the warranty rules.
 */
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Read = { tab: string; rows: SheetRow[] };

/** One import or undo at a time. */
const LOCK = 5_501_226;
const CHUNK = 500;

export type ImportPlan =
  | { ok: true; already: boolean; partnerName: string; rows: PlanRow[] }
  | { ok: false; error: string; blockers: Blocker[] };

/** What an import would do, checked against what is there. Only reads. */
async function check(tx: Pick<Tx, "select">, tabs: Read[], partnerId: string, today: string): Promise<ImportPlan> {
  const no = (error: string, blockers: Blocker[] = []): ImportPlan => ({ ok: false, error, blockers });
  const [partner] = await tx.select({ name: partners.businessName, status: partners.status }).from(partners).where(eq(partners.id, partnerId));
  if (!partner || partner.status !== "approved") return no("Pick the partner these deliveries belong to.");
  const plan = planArchive(tabs, today);
  if (plan.blockers.length) return no("Some rows are not clear enough to import. Nothing was saved.", plan.blockers.slice(0, 200));

  const active = await tx
    .select({ partnerId: historicalImports.partnerId, contentHash: historicalImports.contentHash, tabHashes: historicalImports.tabHashes })
    .from(historicalImports)
    .where(isNull(historicalImports.undoneAt));
  const same = active.find((i) => i.contentHash === contentHash(tabs));
  if (same) return same.partnerId === partnerId ? { ok: true, already: true, partnerName: partner.name, rows: plan.rows } : no("This file is already in the archive under another partner. Undo that import first.");
  const hashes = tabs.map((t) => tabHash(t.rows));
  if (new Set(hashes).size !== hashes.length) return no("Two of these tabs hold the same rows. Leave one out.");
  if (active.some((i) => i.tabHashes.some((x) => hashes.includes(x)))) return no("One of these tabs is already in the archive. Leave it out, or undo the import that brought it in.");
  const names = tabs.map((t) => t.tab);
  const [taken] = await tx
    .select({ tab: historicalDeliveries.sourceTab })
    .from(historicalDeliveries)
    .where(and(eq(historicalDeliveries.partnerId, partnerId), inArray(historicalDeliveries.sourceTab, names)))
    .limit(1);
  if (taken) return no("The archive already has rows from a tab with this name, and this file is different. Undo that import first, then import the new file.");
  return { ok: true, already: false, partnerName: partner.name, rows: plan.rows };
}

export const previewImport = (db: Database, tabs: Read[], partnerId: string, today: string) =>
  db.transaction((tx) => check(tx, tabs, partnerId, today), { accessMode: "read only" });

export type ImportResult = { ok: true; already: boolean; rows: number } | { ok: false; error: string; blockers: Blocker[] };

/** All rows in one transaction, or none. The same file twice changes nothing the second time. */
export async function importArchive(db: Database, input: { tabs: Read[]; partnerId: string; actorUserId: string; today: string }): Promise<ImportResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
    const plan = await check(tx, input.tabs, input.partnerId, input.today);
    if (!plan.ok) return plan;
    if (plan.already) return { ok: true, already: true, rows: plan.rows.length };
    const [made] = await tx
      .insert(historicalImports)
      .values({ partnerId: input.partnerId, contentHash: contentHash(input.tabs), tabHashes: input.tabs.map((t) => tabHash(t.rows)), rowCount: plan.rows.length, createdBy: input.actorUserId })
      .returning({ id: historicalImports.id });
    const rows = plan.rows.map(({ tab, row, ...r }) => ({ ...r, sourceTab: tab, sourceRow: row, importId: made.id, partnerId: input.partnerId }));
    for (let i = 0; i < rows.length; i += CHUNK) await tx.insert(historicalDeliveries).values(rows.slice(i, i + CHUNK));
    return { ok: true, already: false, rows: rows.length };
  });
}

/** Takes a whole import back out. The record that it happened stays. */
export async function undoImport(db: Database, importId: string, actorUserId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
    const [done] = await tx
      .update(historicalImports)
      .set({ undoneAt: new Date(), undoneBy: actorUserId })
      .where(and(eq(historicalImports.id, importId), isNull(historicalImports.undoneAt)))
      .returning({ id: historicalImports.id });
    if (!done) return false;
    await tx.delete(historicalDeliveries).where(eq(historicalDeliveries.importId, importId));
    return true;
  });
}

/**
 * The owner says yes to the later year, for one row or for the rows shown.
 * With more than one, a reading over six months after the date added is left
 * out: that one needs a look of its own.
 */
export async function confirmWarranty(db: Database, ids: string[], actorUserId: string): Promise<number> {
  if (!ids.length) return 0;
  const done = await db
    .update(historicalDeliveries)
    .set({ warrantyDay: sql`${historicalDeliveries.warrantyReading}`, warrantyState: "confirmed", confirmedBy: actorUserId, confirmedAt: new Date() })
    .where(
      and(
        inArray(historicalDeliveries.id, ids),
        eq(historicalDeliveries.warrantyState, "needs_confirmation"),
        ids.length > 1 ? sql`${historicalDeliveries.warrantyReading} - ${historicalDeliveries.addedDay} <= ${sql.raw(String(WARRANTY_FAR_DAYS))}` : undefined,
      ),
    )
    .returning({ id: historicalDeliveries.id });
  return done.length;
}

/** Back to "needs your confirmation". */
export async function reopenWarranty(db: Database, id: string): Promise<boolean> {
  const done = await db
    .update(historicalDeliveries)
    .set({ warrantyDay: null, warrantyState: "needs_confirmation", confirmedBy: null, confirmedAt: null })
    .where(and(eq(historicalDeliveries.id, id), eq(historicalDeliveries.warrantyState, "confirmed")))
    .returning({ id: historicalDeliveries.id });
  return done.length > 0;
}

/** What a partner's member sees. No sheet row, no import, no reading that still waits for the owner. */
const PARTNER_COLUMNS = {
  id: historicalDeliveries.id,
  addedText: historicalDeliveries.addedText,
  addedDay: historicalDeliveries.addedDay,
  statusText: historicalDeliveries.statusText,
  status: sql<ArchiveStatus>`${historicalDeliveries.status}`,
  warrantyText: historicalDeliveries.warrantyText,
  warrantyDay: historicalDeliveries.warrantyDay,
  warrantyState: sql<WarrantyState>`${historicalDeliveries.warrantyState}`,
  clientText: historicalDeliveries.clientText,
  byText: historicalDeliveries.byText,
};
const NEWEST = [desc(historicalDeliveries.addedDay), asc(historicalDeliveries.sourceTab), desc(historicalDeliveries.sourceRow)];

/** `partnerId` comes from the member's session, never from the browser. */
export const partnerArchive = (db: Database, partnerId: string) =>
  db.select(PARTNER_COLUMNS).from(historicalDeliveries).where(eq(historicalDeliveries.partnerId, partnerId)).orderBy(...NEWEST);

export const ownerArchive = (db: Database) =>
  db
    .select({
      ...PARTNER_COLUMNS,
      warrantyReading: historicalDeliveries.warrantyReading,
      tab: historicalDeliveries.sourceTab,
      row: historicalDeliveries.sourceRow,
      partnerId: historicalDeliveries.partnerId,
      partnerName: partners.businessName,
    })
    .from(historicalDeliveries)
    .innerJoin(partners, eq(partners.id, historicalDeliveries.partnerId))
    .orderBy(...NEWEST);

export const listImports = (db: Database) =>
  db
    .select({ id: historicalImports.id, partnerId: historicalImports.partnerId, partnerName: partners.businessName, rows: historicalImports.rowCount, at: historicalImports.createdAt, undoneAt: historicalImports.undoneAt })
    .from(historicalImports)
    .innerJoin(partners, eq(partners.id, historicalImports.partnerId))
    .orderBy(desc(historicalImports.createdAt));

export const approvedPartners = (db: Database) =>
  db.select({ id: partners.id, name: partners.businessName }).from(partners).where(eq(partners.status, "approved")).orderBy(asc(partners.businessName));
