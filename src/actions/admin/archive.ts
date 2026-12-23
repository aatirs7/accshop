"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { confirmWarranty, importArchive, previewImport, reopenWarranty, undoImport } from "@/lib/historical/archive";
import type { Blocker, PlanRow } from "@/lib/historical/plan";
import { MAX_CHARS, MAX_ROWS, MAX_TABS, readTab, type Problem } from "@/lib/historical/sheet";
import { archiveImportOn } from "@/lib/historical/switches";
import { issueTicket, ticketHolds } from "@/lib/historical/ticket";
import type { ActionResult } from "./orders";

// Each action checks the owner and the switch itself, whatever the page showed.
// An error never repeats a cell, and never logs one.

const OFF = "Importing is switched off.";
const AGAIN = "The dry run is missing, too old, or was for another file. Run it again, then come back to this step.";
const input = z.object({
  tabs: z.array(z.object({ tab: z.string().trim().min(1).max(60), text: z.string().max(MAX_CHARS) })).min(1).max(MAX_TABS),
  partnerId: z.string().min(1).max(40),
  ticket: z.string().max(200),
});
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

type Refused = { ok: false; error: string; problems?: Problem[]; blockers?: Blocker[] };

function read(raw: { tab: string; text: string }[]) {
  const tabs = raw.map((t) => ({ tab: t.tab, ...readTab(t.tab, t.text) }));
  return { tabs, problems: tabs.flatMap((t) => t.problems) };
}

export type PreviewResult = { ok: true; already: boolean; partnerName: string; rows: PlanRow[]; ticket: string } | Refused;

/** Step 2: exactly what would be saved, row by row. Reads only. */
export async function previewArchiveImport(raw: unknown): Promise<PreviewResult> {
  const admin = await requireAdmin();
  if (!archiveImportOn()) return { ok: false, error: OFF };
  const p = input.safeParse(raw);
  if (!p.success) return { ok: false, error: "Pick the partner these deliveries belong to." };
  const { tabs, problems } = read(p.data.tabs);
  if (problems.length) return { ok: false, error: "The file was refused.", problems: problems.slice(0, 200) };
  if (!ticketHolds(p.data.ticket, "dry run", tabs, admin.id)) return { ok: false, error: AGAIN };
  const plan = await previewImport(db, tabs, p.data.partnerId, today());
  if (!plan.ok) return plan;
  return { ok: true, already: plan.already, partnerName: plan.partnerName, rows: plan.rows, ticket: issueTicket("preview", tabs, admin.id, p.data.partnerId) };
}

export type ImportActionResult = { ok: true; already: boolean; rows: number } | Refused;

/** Step 3: saves the rows that were shown. The owner says how many were all added in 2026. */
export async function importToArchive(raw: unknown): Promise<ImportActionResult> {
  const admin = await requireAdmin();
  if (!archiveImportOn()) return { ok: false, error: OFF };
  const p = input.extend({ confirmedRows: z.number().int().min(1).max(MAX_TABS * MAX_ROWS) }).safeParse(raw);
  if (!p.success) return { ok: false, error: "Tick that the rows are right first." };
  const { tabs, problems } = read(p.data.tabs);
  if (problems.length) return { ok: false, error: "The file was refused.", problems: problems.slice(0, 200) };
  if (!ticketHolds(p.data.ticket, "preview", tabs, admin.id, p.data.partnerId)) return { ok: false, error: AGAIN };
  if (tabs.reduce((n, t) => n + t.rows.length, 0) !== p.data.confirmedRows) return { ok: false, error: AGAIN };
  try {
    const r = await importArchive(db, { tabs, partnerId: p.data.partnerId, actorUserId: admin.id, today: today() });
    if (r.ok) revalidatePath("/admin/partners/archive");
    return r;
  } catch (e) {
    // A database error can carry the row it failed on, so only its kind is logged.
    console.error("[archive] import failed, nothing was saved:", e instanceof Error ? e.name : "unknown error");
    return { ok: false, error: "The import did not finish. Nothing was saved. Try again." };
  }
}

/** Works with the import switch off too, so a wrong import can always be taken back. */
export async function undoArchiveImport(importId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!(await undoImport(db, String(importId), admin.id))) return { ok: false, error: "That import was already undone." };
  revalidatePath("/admin/partners/archive");
  return { ok: true };
}

const idList = z.array(z.string().min(1).max(40)).min(1).max(MAX_TABS * MAX_ROWS);

export async function confirmArchiveWarranty(ids: string[]): Promise<ActionResult> {
  const admin = await requireAdmin();
  const p = idList.safeParse(ids);
  if (!p.success || !(await confirmWarranty(db, p.data, admin.id))) return { ok: false, error: "Nothing was waiting for your confirmation. Reload the page." };
  revalidatePath("/admin/partners/archive");
  return { ok: true };
}

export async function reopenArchiveWarranty(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!(await reopenWarranty(db, String(id)))) return { ok: false, error: "This date was not confirmed. Reload the page." };
  revalidatePath("/admin/partners/archive");
  return { ok: true };
}
