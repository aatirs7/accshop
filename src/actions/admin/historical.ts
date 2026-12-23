"use server";

import { z } from "zod";
import { requireAdmin } from "@/lib/auth-helpers";
import { matchContext } from "@/lib/historical/context";
import { dryRun, MAX_CHARS, MAX_TABS, readTab, type DryRun, type Problem } from "@/lib/historical/sheet";

const input = z.object({
  tabs: z.array(z.object({ tab: z.string().trim().min(1).max(60), text: z.string().max(MAX_CHARS) })).min(1).max(MAX_TABS),
  buyers: z.array(z.string().max(200)).max(50),
});

export type DryRunResult = { ok: true; report: DryRun } | { ok: false; error: string; problems: Problem[] };

/**
 * The dry run report. The browser has already checked the file; the server
 * checks it again and trusts nothing it was told. Saves, logs and sends
 * nothing: no table is written, and an error never repeats what was in a cell.
 */
export async function historicalDryRun(raw: unknown): Promise<DryRunResult> {
  await requireAdmin();
  const p = input.safeParse(raw);
  if (!p.success) return { ok: false, error: "Choose up to five small CSV files, one for each tab.", problems: [] };
  if (new Set(p.data.tabs.map((t) => t.tab)).size !== p.data.tabs.length) return { ok: false, error: "Two tabs have the same name.", problems: [] };
  const read = p.data.tabs.map((t) => ({ tab: t.tab, ...readTab(t.tab, t.text) }));
  const problems = read.flatMap((t) => t.problems);
  if (problems.length) return { ok: false, error: "The file was refused.", problems: problems.slice(0, 200) };
  const { orders, units } = await matchContext(p.data.buyers);
  return { ok: true, report: dryRun(read, orders, units) };
}
