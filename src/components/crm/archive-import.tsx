"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { importToArchive, previewArchiveImport, type ImportActionResult, type PreviewResult } from "@/actions/admin/archive";
import type { ImportCheck } from "@/actions/admin/historical";
import { SectionLabel } from "@/components/crm/page-header";
import { Button } from "@/components/ui/button";
import { ADDED_YEAR, ARCHIVE_STATUSES, ARCHIVE_STATUS_LABEL, type PlanRow } from "@/lib/historical/plan";
import { fmtDay } from "@/lib/historical/text";

const box = "mx-auto w-full max-w-3xl rounded-xl border border-border/60 bg-card/60 p-4 space-y-4";
const LINES = 500;

/**
 * Only on the page when importing is switched on, and only under a finished
 * dry run. Three presses: pick the partner, see every row, import.
 */
export function ArchiveImport({ check, tabs, partners }: { check: ImportCheck; tabs: { tab: string; text: string }[]; partners: { id: string; name: string }[] }) {
  const [partnerId, setPartnerId] = useState("");
  const [preview, setPreview] = useState<Extract<PreviewResult, { ok: true }> | null>(null);
  const [refused, setRefused] = useState<Extract<PreviewResult, { ok: false }> | null>(null);
  const [done, setDone] = useState<Extract<ImportActionResult, { ok: true }> | null>(null);
  const [sure, setSure] = useState(false);
  const [pending, start] = useTransition();

  const go = (step: () => Promise<PreviewResult | ImportActionResult>, then: (r: never) => void) =>
    start(async () => {
      setRefused(null);
      const r = await step().catch(() => ({ ok: false as const, error: "That did not work. Nothing was saved. Try again." }));
      if (r.ok) then(r as never);
      else setRefused(r);
    });

  if (!check.ready)
    return (
      <section className="space-y-2">
        <SectionLabel>import to the archive</SectionLabel>
        <div className={box}>
          <p className="text-sm font-medium">This file is not ready to import.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {check.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      </section>
    );

  if (done)
    return (
      <section className="space-y-2" role="status">
        <SectionLabel>import to the archive</SectionLabel>
        <div className={`${box} text-center`}>
          <p className="font-medium">{done.already ? "This file was already in the archive. Nothing was added twice." : `${done.rows} rows are in the archive.`}</p>
          <p className="text-sm">
            <Link href="/admin/partners/archive" className="underline underline-offset-4">
              Open the archive
            </Link>
          </p>
        </div>
      </section>
    );

  const rows = preview?.rows ?? [];
  const waiting = rows.filter((r) => r.warrantyState === "needs_confirmation").length;
  return (
    <section className="space-y-2">
      <SectionLabel>import to the archive</SectionLabel>
      <div className={box}>
        <p className="text-sm text-muted-foreground">The archive is a list of its own. It never touches orders, stock, units, warranty rules or money.</p>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Whose deliveries are these?</span>
          <select
            className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
            value={partnerId}
            onChange={(e) => {
              setPartnerId(e.target.value);
              setPreview(null);
              setRefused(null);
              setSure(false);
            }}
          >
            <option value="">Pick a partner</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {!preview && (
          <Button className="h-11 w-full" disabled={!partnerId || pending} onClick={() => go(() => previewArchiveImport({ tabs, partnerId, ticket: check.ticket }), (r: Extract<PreviewResult, { ok: true }>) => setPreview(r))}>
            {pending ? "Reading" : "Show what would be saved"}
          </Button>
        )}
        {preview && (
          <>
            <p className="text-center text-sm">
              <span className="font-medium">{rows.length}</span> rows for <span className="font-medium">{preview.partnerName}</span>. {preview.already ? "This file is already in the archive." : "Nothing is saved yet."}
            </p>
            <p className="text-center text-sm text-muted-foreground">
              {ARCHIVE_STATUSES.flatMap((s) => {
                const n = rows.filter((r) => r.status === s).length;
                return n ? [`${ARCHIVE_STATUS_LABEL[s]} ${n}`] : [];
              }).join(" · ")}
              {waiting > 0 && ` · ${waiting} warranty ${waiting === 1 ? "end needs" : "ends need"} your confirmation after the import`}
            </p>
            <details open className="rounded-lg border border-border/60 p-3 text-sm">
              <summary className="flex min-h-11 cursor-pointer items-center font-medium">Every row that would be saved</summary>
              <ul className="max-h-96 divide-y divide-border/50 overflow-y-auto">
                {rows.slice(0, LINES).map((r) => (
                  <PlanLine key={`${r.tab}:${r.row}`} r={r} />
                ))}
              </ul>
              {rows.length > LINES && <p className="pt-2 text-muted-foreground">The first {LINES} rows are shown.</p>}
            </details>
            {!preview.already && (
              <>
                <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                  <span>
                    All {rows.length} rows were added to the sheet in {ADDED_YEAR}, and they belong to {preview.partnerName}.
                  </span>
                </label>
                <Button className="h-11 w-full" disabled={!sure || pending} onClick={() => go(() => importToArchive({ tabs, partnerId, ticket: preview.ticket, confirmedRows: rows.length }), (r: Extract<ImportActionResult, { ok: true }>) => setDone(r))}>
                  {pending ? "Importing" : `Import ${rows.length} rows`}
                </Button>
                <p className="text-center text-xs text-muted-foreground">You can undo the whole import later on the archive page.</p>
              </>
            )}
          </>
        )}
        {refused && (
          <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm">
            <p className="font-medium">{refused.error}</p>
            <ul className="space-y-1 text-muted-foreground">
              {[...(refused.problems ?? []), ...(refused.blockers ?? [])].slice(0, 50).map((p, i) => (
                <li key={i}>
                  {p.tab}
                  {p.row ? `, row ${p.row}` : ""}: {p.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function PlanLine({ r }: { r: PlanRow }) {
  const warranty =
    r.warrantyState === "needs_confirmation"
      ? `"${r.warrantyText}", needs your confirmation. With the next year it would end ${fmtDay(r.warrantyReading!)}`
      : r.warrantyState === "read"
        ? `"${r.warrantyText}", read as ${fmtDay(r.warrantyDay!)}`
        : r.warrantyState === "empty"
          ? "empty"
          : `"${r.warrantyText}", not a clear date`;
  return (
    <li className="space-y-0.5 break-words py-2 text-muted-foreground">
      <p className="text-foreground">
        {r.tab}, row {r.row}: {ARCHIVE_STATUS_LABEL[r.status]}
        {r.status === "unknown" && r.statusText.trim() ? ` ("${r.statusText}")` : ""}
      </p>
      <p>
        Added &quot;{r.addedText}&quot;, read as {fmtDay(r.addedDay)}.
      </p>
      <p>Warranty end {warranty}.</p>
      <p>
        Client {r.clientText.trim() ? `"${r.clientText}"` : "unknown"}. Delivered by {r.byText.trim() ? `"${r.byText}"` : "unknown"}.
      </p>
    </li>
  );
}
