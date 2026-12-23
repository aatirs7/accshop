"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ARCHIVE_STATUSES, ARCHIVE_STATUS_LABEL, farReading, type ArchiveStatus, type WarrantyState } from "@/lib/historical/plan";
import { fmtDay } from "@/lib/historical/text";
import { cn } from "@/lib/utils";

/** What anyone looking at the archive sees. */
export type ArchiveRow = {
  id: string;
  addedText: string;
  addedDay: string;
  statusText: string;
  status: ArchiveStatus;
  warrantyText: string;
  warrantyDay: string | null;
  warrantyState: WarrantyState;
  clientText: string;
  byText: string;
};
/** What only the owner sees. */
export type OwnerRow = ArchiveRow & { warrantyReading: string | null; tab: string; row: number; partnerId: string; partnerName: string };

const PAGE = 50;
const TONE: Record<ArchiveStatus, string> = {
  delivered: "border-brand-success/40 text-brand-success",
  replaced: "border-brand-warning/40 text-brand-warning",
  returned: "border-brand-warning/40 text-brand-warning",
  refunded: "border-destructive/40 text-destructive",
  pending: "text-foreground",
  unknown: "text-muted-foreground",
};
const month = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const written = (text: string) => (text.trim() ? `Sheet says "${text.trim()}"` : "Empty in the sheet");

function Fact({ label, value, note, tone }: { label: string; value: React.ReactNode; note?: string; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("break-words text-sm", tone)}>{value}</dd>
      {note && <dd className="break-words text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

function Warranty({ r }: { r: ArchiveRow }) {
  const value =
    r.warrantyDay !== null ? fmtDay(r.warrantyDay) : r.warrantyState === "needs_confirmation" ? "Year not confirmed yet" : r.warrantyState === "empty" ? "Unknown" : "Not a clear date";
  return <Fact label="Recorded warranty end" value={value} tone={r.warrantyDay ? undefined : "text-muted-foreground"} note={written(r.warrantyText)} />;
}

/**
 * The archive as a list: search, one status, one month. The owner's page, the
 * partner portal and the preview all use this. Its counts are of this list
 * only, and `extra` is where the owner's buttons go.
 */
export function ArchiveList<R extends ArchiveRow>({ rows, source, extra }: { rows: R[]; source?: (r: R) => string; extra?: (r: R) => React.ReactNode }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<ArchiveStatus | "all">("all");
  const [ym, setYm] = useState("all");
  const [limit, setLimit] = useState(PAGE);
  const months = useMemo(() => [...new Set(rows.map((r) => r.addedDay.slice(0, 7)))].sort().reverse(), [rows]);
  const found = useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (ym !== "all" && !r.addedDay.startsWith(ym)) return false;
      if (!t) return true;
      const texts = [r.addedText, fmtDay(r.addedDay), r.statusText, ARCHIVE_STATUS_LABEL[r.status], r.warrantyText, r.warrantyDay ? fmtDay(r.warrantyDay) : "", r.clientText, r.byText, source?.(r) ?? ""];
      return texts.some((v) => v.toLowerCase().includes(t));
    });
  }, [rows, q, ym, source]);
  const shown = status === "all" ? found : found.filter((r) => r.status === status);
  const count = (s: ArchiveStatus) => found.filter((r) => r.status === s).length;
  const noNames = rows.length > 0 && rows.every((r) => !r.clientText.trim() && !r.byText.trim());
  const chips = [{ key: "all" as const, label: "All", n: found.length }, ...ARCHIVE_STATUSES.filter((s) => rows.some((r) => r.status === s)).map((s) => ({ key: s, label: ARCHIVE_STATUS_LABEL[s], n: count(s) }))];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Filter by status">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={status === c.key}
            onClick={() => setStatus(c.key)}
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm transition-colors",
              status === c.key ? "border-primary/60 bg-primary/15 font-medium" : "border-border/60 bg-card/60 text-muted-foreground hover:text-foreground",
            )}
          >
            {c.label}
            <span className="tabular-nums">{c.n}</span>
          </button>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-xl flex-col gap-2 sm:flex-row">
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search dates, status or names" aria-label="Search the archive" className="h-11" />
        <select value={ym} onChange={(e) => setYm(e.target.value)} aria-label="Month added" className="h-11 rounded-md border border-input bg-background px-3 text-sm">
          <option value="all">All months</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {month(m)}
            </option>
          ))}
        </select>
      </div>
      {noNames && <p className="text-center text-sm text-muted-foreground">Client and delivered by are unknown for every row. They were empty in the sheet.</p>}
      <p className="text-center text-xs text-muted-foreground" role="status">
        {shown.length} of {rows.length} {rows.length === 1 ? "row" : "rows"}
      </p>
      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground">Nothing matches. Clear the search, or pick another status or month.</p>
      ) : (
        <ul className="space-y-2">
          {shown.slice(0, limit).map((r) => (
            <li key={r.id} className="rounded-xl border border-border/60 bg-card/60 p-4">
              <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3", noNames ? "lg:grid-cols-3" : "lg:grid-cols-5")}>
                <Fact label="Date Added to Sheet" value={fmtDay(r.addedDay)} note={written(r.addedText)} />
                <Fact
                  label="Status"
                  value={
                    <Badge variant="outline" className={TONE[r.status]}>
                      {ARCHIVE_STATUS_LABEL[r.status]}
                    </Badge>
                  }
                  note={written(r.statusText)}
                />
                <Warranty r={r} />
                {!noNames && (
                  <>
                    <Fact label="Client, as written" value={r.clientText.trim() || "Unknown"} tone={r.clientText.trim() ? undefined : "text-muted-foreground"} />
                    <Fact label="Delivered by, as written" value={r.byText.trim() || "Unknown"} tone={r.byText.trim() ? undefined : "text-muted-foreground"} />
                  </>
                )}
              </dl>
              {extra?.(r)}
              {source && <p className="mt-3 font-mono text-[11px] text-muted-foreground">{source(r)}</p>}
            </li>
          ))}
        </ul>
      )}
      {shown.length > limit && (
        <div className="text-center">
          <Button variant="outline" onClick={() => setLimit(limit + PAGE)}>
            Show {Math.min(PAGE, shown.length - limit)} more
          </Button>
        </div>
      )}
      <p className="mx-auto max-w-xl text-center text-xs text-muted-foreground">
        Date Added to Sheet is the day the line was written. It does not prove that a student received the account. This list is for reference only.
      </p>
    </div>
  );
}

const sheetRow = (many: boolean) => (r: OwnerRow) => `${many ? `${r.partnerName}, ` : ""}${r.tab}, row ${r.row}`;

/** The owner's view: the same list with the sheet row, and the warranty ends that wait for a yes. */
export function OwnerArchive({ rows, pending, confirm, reopen }: { rows: OwnerRow[]; pending: boolean; confirm: (ids: string[]) => void; reopen: (id: string) => void }) {
  const waiting = rows.filter((r) => r.warrantyState === "needs_confirmation");
  const near = waiting.filter((r) => !farReading(r.addedDay, r.warrantyReading!));
  const far = waiting.length - near.length;
  const many = new Set(rows.map((r) => r.partnerId)).size > 1;
  const source = useMemo(() => sheetRow(many), [many]);
  return (
    <div className="space-y-6">
      {waiting.length > 0 && (
        <section aria-label="Warranty years to confirm" className="mx-auto max-w-2xl space-y-3 rounded-xl border border-brand-warning/50 p-4 text-center">
          <p className="font-medium">
            {waiting.length} warranty {waiting.length === 1 ? "end needs" : "ends need"} your confirmation
          </p>
          <p className="text-sm text-muted-foreground">
            The sheet has no year. These ends come earlier in the year than the date the line was added, for example added in December and ending in January. They may belong to the next year. Nothing is filled in until you say so.
          </p>
          {near.length > 0 && (
            <Button className="h-11" disabled={pending} onClick={() => confirm(near.map((r) => r.id))}>
              Yes, {near.length === 1 ? "it ends" : `all ${near.length} end`} the year after
            </Button>
          )}
          {far > 0 && (
            <p className="text-sm text-muted-foreground">
              {far} {far === 1 ? "is" : "are"} not part of that button, because the date would be more than six months later. Check {far === 1 ? "it" : "them"} one by one in the list.
            </p>
          )}
        </section>
      )}
      <ArchiveList
        rows={rows}
        source={source}
        extra={(r) =>
          r.warrantyState === "needs_confirmation" ? (
            <div className="mt-3 flex flex-col gap-2 rounded-lg border border-brand-warning/40 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <p>
                <span className="font-medium text-brand-warning">Needs your confirmation.</span> With the next year it would end {fmtDay(r.warrantyReading!)}
                {farReading(r.addedDay, r.warrantyReading!) ? ", more than six months after the line was added. The date may be a slip." : "."}
              </p>
              <Button variant="outline" className="h-11 shrink-0" disabled={pending} onClick={() => confirm([r.id])}>
                Yes, {fmtDay(r.warrantyReading!)}
              </Button>
            </div>
          ) : r.warrantyState === "confirmed" ? (
            <p className="mt-3 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              You confirmed the year of this warranty end.
              <button type="button" className="min-h-11 underline underline-offset-4" disabled={pending} onClick={() => reopen(r.id)}>
                Take it back
              </button>
            </p>
          ) : null
        }
      />
    </div>
  );
}
