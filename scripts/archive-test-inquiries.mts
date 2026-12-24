/**
 * Archives the 22 wholesale inquiries the owner confirmed as test data on
 * 2026-12-24. The list next to this file holds ids and content hashes only.
 * A dry run by default: it changes nothing without --apply. --restore undoes it.
 *
 *   DATABASE_URL=... npx tsx --env-file=.env.local scripts/archive-test-inquiries.mts [--apply | --restore]
 *
 * Needs migration 0039. All 22 are archived or none of them.
 */
import { readFileSync } from "node:fs";
import { count, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { bulkInquiries } from "@/lib/db/schema";
import { archiveReviewed, notArchived, restoreInquiries, type ReviewedInquiry } from "@/lib/inquiries/archive";

const NOTE = "Test data, confirmed by the owner on 2026-12-24";
const reviewed = JSON.parse(readFileSync(new URL("./archive-test-inquiries.json", import.meta.url), "utf8")) as ReviewedInquiry[];
const apply = process.argv.includes("--apply");
const counts = async () => {
  const [[all], [open], [fresh]] = await Promise.all([
    db.select({ n: count() }).from(bulkInquiries),
    db.select({ n: count() }).from(bulkInquiries).where(notArchived),
    db.select({ n: count() }).from(bulkInquiries).where(eq(bulkInquiries.status, "new")),
  ]);
  return `${all.n} in the table, ${open.n} not archived, ${fresh.n} with status new`;
};

console.log(`Before: ${await counts()}`);
if (process.argv.includes("--restore")) {
  console.log(`Restored ${await restoreInquiries(db, reviewed.map((r) => r.id), null)} of ${reviewed.length}`);
} else {
  const r = await archiveReviewed(db, { reviewed, note: NOTE, apply });
  if (!r.ok) {
    console.log(`Refused, nothing was changed:\n${r.problems.join("\n")}`);
    process.exit(1);
  }
  console.log(r.already ? `Already archived: ${r.already}` : apply ? `Archived ${r.archived}` : `Dry run: all ${reviewed.length} match and can be archived. Run again with --apply.`);
}
console.log(`After: ${await counts()}`);
process.exit(0);
