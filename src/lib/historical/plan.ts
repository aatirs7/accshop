import { COLUMNS, dateOrder, knownStatus, readWithYear, WARRANTY_FAR_DAYS, type SheetRow } from "./sheet";

/**
 * What a cleaned sheet becomes in the archive. Pure code with no database, so
 * the import, its preview and the page of invented examples all read a line
 * the same way. The sheet's own text is always kept beside what was read.
 *
 * The owner confirmed that every line was added in 2026. The warranty end has
 * no year either, and nobody has confirmed that one. An end that falls on or
 * after the date added is in 2026. An end that reads earlier in the year
 * (added in December, ends in January) may belong to 2027: it stays without a
 * date, with the reading that would follow, until the owner says yes.
 */
export const ADDED_YEAR = 2026;

export const ARCHIVE_STATUSES = ["delivered", "replaced", "returned", "refunded", "pending", "unknown"] as const;
export type ArchiveStatus = (typeof ARCHIVE_STATUSES)[number];
export const ARCHIVE_STATUS_LABEL: Record<ArchiveStatus, string> = { delivered: "Delivered", replaced: "Replaced", returned: "Returned", refunded: "Refunded", pending: "Pending", unknown: "Unknown" };

/** empty: nothing in the sheet. unclear: text that is not a clear date. read: a clear date. The other two are the owner's to settle. */
export const WARRANTY_STATES = ["empty", "unclear", "read", "needs_confirmation", "confirmed"] as const;
export type WarrantyState = (typeof WARRANTY_STATES)[number];

export type PlanRow = {
  tab: string;
  row: number;
  addedText: string;
  addedDay: string;
  statusText: string;
  status: ArchiveStatus;
  warrantyText: string;
  /** Only a date nobody has to guess, or one the owner confirmed. */
  warrantyDay: string | null;
  warrantyState: WarrantyState;
  /** The date that would follow if the owner confirms the later year. */
  warrantyReading: string | null;
  clientText: string;
  byText: string;
};

export type Blocker = { tab: string; row: number | null; reason: string };

/** Longer than this after the date added is more likely a slip, so it is never part of "confirm all". */
export const farReading = (addedDay: string, reading: string) => (Date.parse(reading) - Date.parse(addedDay)) / 86_400_000 > WARRANTY_FAR_DAYS;

function readWarranty(text: string, order: ReturnType<typeof dateOrder>, addedDay: string): Pick<PlanRow, "warrantyDay" | "warrantyState" | "warrantyReading"> {
  const none = { warrantyDay: null, warrantyReading: null };
  if (!text.trim()) return { ...none, warrantyState: "empty" };
  const written = readWithYear(text, order, null);
  // A year written in the sheet always stands.
  if (written.day) return { warrantyDay: written.day, warrantyState: "read", warrantyReading: null };
  if (written.why !== "no year") return { ...none, warrantyState: "unclear" };
  const same = readWithYear(text, order, ADDED_YEAR).day;
  if (same && same >= addedDay) return { warrantyDay: same, warrantyState: "read", warrantyReading: null };
  const next = readWithYear(text, order, ADDED_YEAR + 1).day;
  return next ? { warrantyDay: null, warrantyState: "needs_confirmation", warrantyReading: next } : { ...none, warrantyState: "unclear" };
}

/** Every line, or the reasons why nothing may come in. A sheet is taken whole or not at all. */
export function planArchive(tabs: { tab: string; rows: SheetRow[] }[], today: string): { rows: PlanRow[]; blockers: Blocker[] } {
  const rows: PlanRow[] = [];
  const blockers: Blocker[] = [];
  for (const t of tabs) {
    if (!t.rows.length) blockers.push({ tab: t.tab, row: null, reason: "has no rows" });
    const order = dateOrder(t.rows.flatMap((r) => [r.added, r.warranty]));
    for (const r of t.rows) {
      const stop = (reason: string) => blockers.push({ tab: r.tab, row: r.row, reason });
      const added = readWithYear(r.added, order, ADDED_YEAR);
      if (!added.day) {
        stop(added.why === "empty" ? "has no Date Added to Sheet" : `has an unclear Date Added to Sheet, ${added.why}`);
        continue;
      }
      if (Number(added.day.slice(0, 4)) !== ADDED_YEAR) stop(`has another year than ${ADDED_YEAR} written in Date Added to Sheet`);
      else if (added.day > today) stop("has a Date Added to Sheet after today");
      rows.push({
        tab: r.tab,
        row: r.row,
        addedText: r.added,
        addedDay: added.day,
        statusText: r.status,
        status: (knownStatus(r.status)?.toLowerCase() ?? "unknown") as ArchiveStatus,
        warrantyText: r.warranty,
        ...readWarranty(r.warranty, order, added.day),
        clientText: r.client,
        byText: r.by,
      });
    }
  }
  return blockers.length ? { rows: [], blockers } : { rows, blockers };
}

/** The five cells of each line with its row number: what makes two files the same, whatever they are called. */
export const cellsOf = (rows: SheetRow[]) => rows.map((r) => [r.row, ...COLUMNS.map((c) => r[c.key])]);
