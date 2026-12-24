import { createHash } from "node:crypto";
import { and, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { auditLogs, bulkInquiries, orders, users } from "@/lib/db/schema";

type Inquiry = typeof bulkInquiries.$inferSelect;

/** An inquiry the owner still sees and counts. Archived ones stay in the table, out of every list, count and answer. */
export const notArchived = isNull(bulkInquiries.archivedAt);

/** What an inquiry said when it was reviewed. A changed one no longer matches. */
export const fingerprint = (q: Pick<Inquiry, "id" | "name" | "email" | "company" | "quantityInterest" | "message" | "createdAt">): string =>
  createHash("sha256")
    .update(JSON.stringify([q.id, q.name, q.email, q.company, q.quantityInterest, q.message, q.createdAt.toISOString()]))
    .digest("hex");

export type ReviewedInquiry = { id: string; sha256: string };
export type ArchiveResult = { ok: true; archived: number; already: number; ids: string[] } | { ok: false; problems: string[] };

/**
 * Archives one reviewed set, all of it or none of it. Every inquiry has to be
 * exactly as it was reviewed, still new, and from an email with no order.
 * The whole row goes into the audit log first, and restoreInquiries undoes it.
 */
export async function archiveReviewed(db: Database, input: { reviewed: ReviewedInquiry[]; note: string; actorUserId?: string | null; apply: boolean }): Promise<ArchiveResult> {
  const ids = input.reviewed.map((r) => r.id);
  if (!ids.length || new Set(ids).size !== ids.length) return { ok: false, problems: ["The reviewed list is empty or repeats an inquiry."] };
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(bulkInquiries).where(inArray(bulkInquiries.id, ids)).for("update");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const already = rows.filter((r) => r.archivedAt);
    if (already.length === ids.length) return { ok: true as const, archived: 0, already: already.length, ids };

    const problems: string[] = [];
    for (const { id, sha256 } of input.reviewed) {
      const row = byId.get(id);
      if (!row) problems.push(`${id}: not found`);
      else if (row.archivedAt) problems.push(`${id}: already archived`);
      else if (row.status !== "new") problems.push(`${id}: status is ${row.status}`);
      else if (fingerprint(row) !== sha256) problems.push(`${id}: changed since it was reviewed`);
      else {
        const [bought] = await tx.select({ n: count() }).from(orders).innerJoin(users, eq(users.id, orders.userId)).where(eq(sql`lower(${users.email})`, row.email.toLowerCase()));
        if (bought.n > 0) problems.push(`${id}: that email has an order`);
      }
    }
    if (problems.length) return { ok: false as const, problems };
    if (!input.apply) return { ok: true as const, archived: 0, already: 0, ids };

    await tx.insert(auditLogs).values(
      rows.map((r) => ({
        actorUserId: input.actorUserId ?? null,
        action: "inquiry.archived",
        entityType: "bulk_inquiry",
        entityId: r.id,
        metadata: { note: input.note, snapshot: { ...r, createdAt: r.createdAt.toISOString() } },
      })),
    );
    const done = await tx.update(bulkInquiries).set({ archivedAt: new Date(), archiveNote: input.note }).where(and(inArray(bulkInquiries.id, ids), notArchived)).returning({ id: bulkInquiries.id });
    if (done.length !== ids.length) throw new Error("The set changed while it was being archived. Nothing was saved.");
    return { ok: true as const, archived: done.length, already: 0, ids };
  });
}

/** Puts archived inquiries back in the open list, exactly as they were. */
export async function restoreInquiries(db: Database, ids: string[], actorUserId: string | null): Promise<number> {
  if (!ids.length) return 0;
  return db.transaction(async (tx) => {
    const back = await tx
      .update(bulkInquiries)
      .set({ archivedAt: null, archiveNote: null })
      .where(and(inArray(bulkInquiries.id, ids), isNotNull(bulkInquiries.archivedAt)))
      .returning({ id: bulkInquiries.id });
    if (back.length) await tx.insert(auditLogs).values(back.map((r) => ({ actorUserId, action: "inquiry.restored", entityType: "bulk_inquiry", entityId: r.id, metadata: {} })));
    return back.length;
  });
}
