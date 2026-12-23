import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { cellsOf } from "./plan";
import type { SheetRow } from "./sheet";

/**
 * Proof that one step was done for exactly this content, without saving
 * anything: the dry run signs what it read, the preview signs what it showed,
 * and the next step only accepts that signature for the same cells, the same
 * tab names and the same admin.
 */
type Read = { tab: string; rows: SheetRow[] };
export type Step = "dry run" | "preview";

export const TICKET_MINUTES = 60;

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** One tab's cells and row numbers. Its name is left out, so a renamed copy is still the same tab. */
export const tabHash = (rows: SheetRow[]) => sha(cellsOf(rows));
export const contentHash = (tabs: Read[]) => sha(tabs.map((t) => tabHash(t.rows)).sort());

const sign = (step: Step, tabs: Read[], who: string, partnerId: string, until: number) =>
  createHmac("sha256", env.AUTH_SECRET)
    .update(JSON.stringify(["historical archive", step, tabs.map((t) => [t.tab, tabHash(t.rows)]), who, partnerId, until]))
    .digest("hex");

export function issueTicket(step: Step, tabs: Read[], who: string, partnerId = "", now = Date.now()): string {
  const until = now + TICKET_MINUTES * 60_000;
  return `${until}.${sign(step, tabs, who, partnerId, until)}`;
}

export function ticketHolds(ticket: string, step: Step, tabs: Read[], who: string, partnerId = "", now = Date.now()): boolean {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(ticket);
  if (!m || Number(m[1]) < now) return false;
  return timingSafeEqual(Buffer.from(m[2], "hex"), Buffer.from(sign(step, tabs, who, partnerId, Number(m[1])), "hex"));
}
