"use client";

import { useRef, useState, useTransition } from "react";
import { historicalDryRun, type ImportCheck } from "@/actions/admin/historical";
import { ArchiveImport } from "@/components/crm/archive-import";
import { SectionLabel } from "@/components/crm/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COLUMNS, MAX_CHARS, MAX_TABS, ORDER_WINDOW_DAYS, readDate, readTab, type DryRun, type Problem, type RowRef, type YearChoice } from "@/lib/historical/sheet";
import { fmtDay } from "@/lib/historical/text";

type Years = Omit<YearChoice, "tab">;
type Tab = { tab: string; text: string; rows: number; noYear: { added: number; warranty: number }; years: Years };
const NO_YEARS: Years = { added: null, fromRow: null, fromYear: null, warranty: null };
type Buyer = { name: string; orders: number; units: number };

const box = "mx-auto w-full max-w-3xl rounded-xl border border-border/60 bg-card/60 p-4";
/** Google Sheets names a download "File - Tab.csv". */
const tabName = (file: string) => file.replace(/\.csv$/i, "").split(" - ").pop()!.trim().slice(0, 60) || "Tab";
const many = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const rowList = (rows: RowRef[]) => {
  const by = new Map<string, number[]>();
  for (const r of rows) by.set(r.tab, [...(by.get(r.tab) ?? []), r.row]);
  return [...by].map(([tab, n]) => `${tab}: row ${n.join(", ")}`).join(" · ");
};

function Finding({ title, count, children }: { title: string; count: number; children?: React.ReactNode }) {
  return (
    <li className="space-y-1 border-t border-border/60 py-3 first:border-t-0 first:pt-0 last:pb-0">
      <p className="flex items-baseline justify-between gap-4 text-sm font-medium">
        <span>{title}</span>
        <span className="tabular-nums">{count}</span>
      </p>
      {count > 0 && children && <div className="break-words text-sm text-muted-foreground">{children}</div>}
    </li>
  );
}

/** `partners` is only given while importing is switched on. */
export function HistoricalDryRun({ buyers, partners }: { buyers: Buyer[]; partners?: { id: string; name: string }[] }) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DryRun | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  const [pending, start] = useTransition();
  const file = useRef<HTMLInputElement>(null);

  async function choose(files: FileList | null) {
    setReport(null);
    setError(null);
    setProblems([]);
    setTabs([]);
    if (!files?.length) return;
    const list = [...files];
    if (list.length > MAX_TABS) return setError(`Choose up to ${MAX_TABS} files, one for each tab.`);
    if (list.some((f) => !/\.csv$/i.test(f.name) || f.size > MAX_CHARS)) return setError("Choose small CSV files only. In Google Sheets: File, Download, Comma separated values.");
    const read = await Promise.all(list.map(async (f) => ({ tab: tabName(f.name), text: await f.text() })));
    const checked = read.map((t) => ({ ...t, ...readTab(t.tab, t.text) }));
    const found = checked.flatMap((t) => t.problems);
    // A refused file is dropped here. It is never sent anywhere.
    if (file.current) file.current.value = "";
    if (found.length) return setProblems(found);
    setTabs(checked.map((t) => ({ tab: t.tab, text: t.text, rows: t.rows.length, noYear: { added: t.rows.filter((r) => readDate(r.added, null).why === "no year").length, warranty: t.rows.filter((r) => readDate(r.warranty, null).why === "no year").length }, years: NO_YEARS })));
  }

  const run = () =>
    start(async () => {
      setError(null);
      try {
        const r = await historicalDryRun({ tabs: tabs.map(({ tab, text }) => ({ tab, text })), buyers: chosen, years: tabs.map((t) => ({ tab: t.tab.trim(), ...t.years })) });
        if (r.ok) {
          setCheck(r.importCheck ?? null);
          return setReport(r.report);
        }
        setError(r.error);
        setProblems(r.problems);
      } catch {
        setError("The report could not be made. Nothing was saved. Try again.");
      }
    });

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <SectionLabel>1. choose the cleaned copy</SectionLabel>
        <div className={`${box} space-y-3`}>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>In your sheet, check that no filter is on and no row is hidden, so the row numbers stay right.</li>
            <li>Make a new, blank Google Sheet. Do not duplicate the original.</li>
            <li>
              Copy only these five columns, side by side, and paste them into cell A1 with Paste special, Values only: <span className="text-foreground">{COLUMNS.map((c) => c.heading).join(", ")}</span>.
            </li>
            <li>Give the tab its original name. Another tab can come along or be left out. Each one needs the five headings in its first row, so add them if it has none.</li>
            <li>On each tab choose File, Download, Comma separated values. Choose the files here, one for each tab.</li>
          </ol>
          <p className="text-sm">Each file is checked in this browser first. If anything looks like a login, email, phone number, link or code, the whole file is refused and stays on this computer.</p>
          <Input ref={file} type="file" accept=".csv,text/csv" multiple aria-label="CSV files, one for each tab" onChange={(e) => void choose(e.target.files)} />
          {tabs.length > 0 && (
            <div className="space-y-2" role="status">
              {tabs.map((t, i) => (
                <label key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">Tab name</span>
                  <Input className="h-9 max-w-56" value={t.tab} maxLength={60} onChange={(e) => {
                      setReport(null);
                      setTabs(tabs.map((x, k) => (k === i ? { ...x, tab: e.target.value } : x)));
                    }}
                  />
                  <span>{many(t.rows, "row")}, nothing refused</span>
                </label>
              ))}
            </div>
          )}
          {tabs.map((t, i) =>
            t.noYear.added + t.noYear.warranty > 0 ? (
              <YearPicker
                key={i}
                tab={t}
                set={(years) => {
                  setReport(null);
                  setTabs(tabs.map((x, k) => (k === i ? { ...x, years } : x)));
                }}
              />
            ) : null,
          )}
          {problems.length > 0 && (
            <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm">
              <p className="font-medium">Refused. Nothing was saved. Fix these in the new sheet and download it again.</p>
              <ul className="space-y-1 text-muted-foreground">
                {problems.slice(0, 50).map((p, i) => (
                  <li key={i}>
                    {p.tab}
                    {p.row ? `, row ${p.row}` : ""}
                    {p.column ? `, column ${p.column}` : ""}: {p.reason}
                  </li>
                ))}
                {problems.length > 50 && <li>And {problems.length - 50} more.</li>}
              </ul>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </section>

      <section className="space-y-2">
        <SectionLabel>2. orders near the same date, optional</SectionLabel>
        <div className={`${box} space-y-3`}>
          <p className="text-sm text-muted-foreground">You can skip this. It only shows orders from around the same date, for information. Every row stands on its own, and no order is ever linked or saved with it.</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {buyers.map((b) => (
              <li key={b.name}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-sm">
                  <input type="checkbox" className="size-4" checked={chosen.includes(b.name)} onChange={(e) => setChosen(e.target.checked ? [...chosen, b.name] : chosen.filter((x) => x !== b.name))} />
                  <span className="min-w-0 flex-1 break-words">{b.name}</span>
                  <span className="whitespace-nowrap text-muted-foreground">
                    {many(b.orders, "order")}, {many(b.units, "unit")}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {!buyers.length && <p className="text-sm text-muted-foreground">There are no bulk orders yet.</p>}
        </div>
      </section>

      <div className="flex flex-col items-center gap-2 text-center">
        <Button onClick={run} disabled={!tabs.length || tabs.some((t) => !t.tab.trim()) || pending}>
          {pending ? "Reading" : "Show the dry run report"}
        </Button>
        <p className="text-sm text-muted-foreground">The report only reads. It imports nothing and changes no order, unit, stock, warranty or total.</p>
      </div>

      {report && <Report r={report} picked={chosen.length > 0} />}
      {report && check && partners && <ArchiveImport key={check.ready ? check.ticket : "not ready"} check={check} tabs={tabs.map(({ tab, text }) => ({ tab, text }))} partners={partners} />}
    </div>
  );
}

const select = "h-11 w-full rounded-lg border border-input bg-background px-3 text-sm";

/** The owner says the year. Nothing is preselected, and the sheet's own text stays as written. */
function YearPicker({ tab, set }: { tab: Tab; set: (y: Years) => void }) {
  const y = tab.years;
  const now = new Date().getFullYear();
  const years = [now - 2, now - 1, now, now + 1, now + 2];
  const list = (label: string, value: Years["warranty"], on: (v: string) => void, after = false) => (
    <label className="space-y-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select className={select} value={value ?? ""} onChange={(e) => on(e.target.value)}>
        <option value="">No year, leave unclear</option>
        {after && <option value="after">First such day on or after Date Added</option>}
        {years.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
  const num = (v: string) => (v ? Number(v) : null);
  return (
    <fieldset className="space-y-3 rounded-lg border border-border/60 p-3">
      <legend className="px-1 text-sm font-medium">{tab.tab}: dates without a year</legend>
      <p className="text-sm text-muted-foreground">
        {many(tab.noYear.added, "added date")} and {many(tab.noYear.warranty, "warranty end")} have no year. Pick one only if you know it. A year written in the sheet always stays, and so does the original text.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {list("Year of Date Added to Sheet", y.added, (v) => set({ ...y, added: num(v) }))}
        {list("Year of the warranty end", y.warranty, (v) => set({ ...y, warranty: v === "after" ? "after" : num(v) }), true)}
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Only if the list crosses New Year: from sheet row</span>
          <Input type="number" inputMode="numeric" min={2} className="h-11" value={y.fromRow ?? ""} onChange={(e) => set({ ...y, fromRow: num(e.target.value) })} />
        </label>
        {list("Date Added is in this year from that row on", y.fromYear, (v) => set({ ...y, fromYear: num(v) }))}
      </div>
    </fieldset>
  );
}

function Report({ r, picked }: { r: DryRun; picked: boolean }) {
  return (
    <section className="space-y-2" aria-live="polite">
      <SectionLabel>dry run report</SectionLabel>
      <div className={`${box} space-y-4`}>
        <p className="text-center text-sm">
          <span className="font-medium">{r.ready}</span> of <span className="font-medium">{r.read}</span> rows have a clear date and a known status. Nothing was saved.
        </p>
        <ul>
          <Finding title="Rows read" count={r.read}>
            {r.tabs.map((t) => `${t.tab}: ${many(t.rows, "row")}, ${t.empty} empty, ${t.order ? `dates are ${t.order}` : "date order not proven"}`).join(" · ")}
          </Finding>
          <Finding title="Years you picked" count={r.picked.added + r.picked.warranty}>
            {many(r.picked.added, "added date")}, {many(r.picked.warranty, "warranty end")}. The sheet had no year for these.
          </Finding>
          {r.span && (
            <li className="border-t border-border/60 py-3 text-sm text-muted-foreground">
              Added between {fmtDay(r.span.from)} and {fmtDay(r.span.to)}.
            </li>
          )}
          <Finding title="The list may cross New Year at" count={r.mayCrossYear.length}>
            {rowList(r.mayCrossYear)}
          </Finding>
          <Finding title="Date Added is after today" count={r.afterToday.length}>
            {rowList(r.afterToday)}
          </Finding>
          <Finding title="Date Added to Sheet is unclear" count={r.unclearAdded.length}>
            {r.unclearAdded.map((x) => `${x.tab} row ${x.row}, ${x.why}`).join(" · ")}
          </Finding>
          <Finding title="Recorded warranty end is empty or unclear" count={r.unclearWarranty.length}>
            {r.unclearWarranty.map((x) => `${x.tab} row ${x.row}, ${x.why}`).join(" · ")}
          </Finding>
          <Finding title="Warranty end is before the date added" count={r.warrantyBeforeAdded.length}>
            {rowList(r.warrantyBeforeAdded)}
          </Finding>
          <Finding title="Client is unknown" count={r.noClient.length}>
            Nothing to fix. An empty name stays unknown. {rowList(r.noClient)}
          </Finding>
          <Finding title="Status as written, and how it is read" count={r.statuses.filter((s) => s.known).reduce((n, s) => n + s.rows, 0)}>
            {r.statuses.filter((s) => s.known).map((s) => `${s.text}: ${s.rows}, read as ${s.readAs}`).join(" · ")}
          </Finding>
          <Finding title="Status we do not know" count={r.statuses.filter((s) => !s.known).reduce((n, s) => n + s.rows, 0)}>
            {r.statuses.filter((s) => !s.known).map((s) => `${s.text}: ${s.rows}`).join(" · ")}
          </Finding>
          <Finding title="Possible repeats: same date, client and status" count={r.repeats.length}>
            {r.repeats.map(rowList).join(" | ")}
          </Finding>
        </ul>
        <details className="rounded-lg border border-border/60 p-3 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">Every row, as written and as read</summary>
          <ul className="space-y-2 pt-2">
            {r.lines.map((x) => (
              <li key={`${x.tab}:${x.row}`} className="break-words text-muted-foreground">
                <span className="text-foreground">
                  {x.tab} row {x.row}
                </span>
                : {x.status || "no status"}. Added {x.added ? `"${x.added}"` : "empty"}, {x.addedDay ? `read as ${fmtDay(x.addedDay)}` : "unclear"}. Warranty {x.warranty ? `"${x.warranty}"` : "empty"}, {x.warrantyDay ? `read as ${fmtDay(x.warrantyDay)}` : "unclear"}.
              </li>
            ))}
          </ul>
          {r.read > r.lines.length && <p className="pt-2">The first {r.lines.length} rows are shown.</p>}
        </details>
        {picked ? (
          <details className="rounded-lg border border-border/60 p-3 text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center font-medium">Orders near the same date, for information only</summary>
            <p className="pb-3 text-muted-foreground">There is nothing to solve here. Rows are never linked to an order, and none of this is saved.</p>
            <ul>
              <Finding title="Possibly already in ACCSHOPP" count={r.maybeInAccshopp.length}>
                A unit was handed over within a day of these. {rowList(r.maybeInAccshopp)}
              </Finding>
              <Finding title="More than one order fits, none chosen" count={r.severalOrders.length}>
                {rowList(r.severalOrders)}
              </Finding>
              <Finding title={`No order in the ${ORDER_WINDOW_DAYS} days before`} count={r.noOrder.length}>
                {rowList(r.noOrder)}
              </Finding>
            </ul>
            <ul className="space-y-2 pt-3">
              {r.suggested.map((s) => (
                <li key={s.order.id} className="rounded-lg border border-border/60 p-3 text-sm">
                  <p className="flex flex-wrap justify-between gap-x-4">
                    <span className="font-medium">
                      {s.order.buyer}, {fmtDay(s.order.soldDay)}
                    </span>
                    <span className="text-muted-foreground">
                      {s.rows.length} of {s.order.units} units
                    </span>
                  </p>
                  {s.rows.length > 0 && <p className="break-words text-muted-foreground">{rowList(s.rows)}</p>}
                  {s.over > 0 && <p>{many(s.over, "row")} past the size of this order, not suggested.</p>}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <p className="text-center text-sm text-muted-foreground">Date Added to Sheet is when the line was written. It is not proof that a student received the account. The recorded warranty end stays as written.</p>
      </div>
    </section>
  );
}
