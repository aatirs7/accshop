import { and, eq, gt, inArray, isNotNull, or } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { portalUnitNotes, unitDistributions } from "@/lib/db/schema";
import { LIVE_STATES } from "@/lib/delivery/state";
import { portalAudit } from "./audit";
import { portalCan } from "./permissions";
import type { PortalViewer } from "./sessions";
import { ownUnit } from "./workspace";

export const STUDENT_REF_MAX = 80;
export const UNIT_NOTES_MAX = 500;

export type UnitUpdateInput = {
  slotId: string;
  studentRef?: unknown;
  notes?: unknown;
  /** "YYYY-MM-DD", or "" to clear. Undefined leaves it as it is. */
  distributedOn?: unknown;
};

export type UnitUpdateResult = { ok: true; changed: string[] } | { ok: false; error: string };

const clean = (v: unknown, max: number): string | null | { error: string } => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return { error: "That value isn't text." };
  // No control characters, so nothing odd lands in an export.
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (t.length > max) return { error: `Keep it under ${max} characters.` };
  return t || null;
};

/** Noon New York on the given day, so the date reads the same everywhere. */
function dayToDate(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = new Date(`${day}T17:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day ? null : d;
}

/**
 * A member updates their own organization's record of one unit: student
 * reference, notes, and the day they handed it on. Only units on the
 * organization's own paid orders; the received date (the owner's handover)
 * is never changed here. Every change is audited by member, with field
 * names only, never the values. While the unit is out with a student through
 * their ticket, that send is the record, so the reference and the day are held.
 */
export async function updateOwnUnit(
  db: Database,
  viewer: PortalViewer,
  input: UnitUpdateInput,
  now: Date = new Date(),
): Promise<UnitUpdateResult> {
  if (!portalCan(viewer, "edit_unit_notes")) return { ok: false, error: "Not allowed." };
  const unit = await ownUnit(db, viewer.partnerId, String(input.slotId ?? ""));
  if (!unit) return { ok: false, error: "That unit isn't on your orders." };

  const ref = input.studentRef === undefined ? undefined : clean(input.studentRef, STUDENT_REF_MAX);
  const notes = input.notes === undefined ? undefined : clean(input.notes, UNIT_NOTES_MAX);
  if (ref && typeof ref === "object") return { ok: false, error: `Student reference: ${ref.error}` };
  if (notes && typeof notes === "object") return { ok: false, error: `Notes: ${notes.error}` };

  let distributedAt: Date | null | undefined;
  if (input.distributedOn !== undefined) {
    const day = typeof input.distributedOn === "string" ? input.distributedOn.trim() : "";
    if (day === "") distributedAt = null;
    else {
      const d = dayToDate(day);
      if (!d) return { ok: false, error: "Pick a valid distribution date." };
      if (!unit.receivedAt) return { ok: false, error: "This unit hasn't been handed over to you yet, so it can't be distributed." };
      if (d.toISOString().slice(0, 10) < unit.receivedAt.toISOString().slice(0, 10)) {
        return { ok: false, error: "The distribution date can't be before the day you received it." };
      }
      if (d.getTime() > now.getTime() + 86_400_000) return { ok: false, error: "The distribution date can't be in the future." };
      distributedAt = d;
    }
  }

  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(portalUnitNotes).where(eq(portalUnitNotes.slotId, unit.id)).for("update");
    const next = {
      studentRef: ref === undefined ? before?.studentRef ?? null : (ref as string | null),
      notes: notes === undefined ? before?.notes ?? null : (notes as string | null),
      distributedAt: distributedAt === undefined ? before?.distributedAt ?? null : distributedAt,
    };
    const changed: string[] = [];
    if ((before?.studentRef ?? null) !== next.studentRef) changed.push("student_reference");
    if ((before?.notes ?? null) !== next.notes) changed.push("notes");
    if ((before?.distributedAt?.getTime() ?? null) !== (next.distributedAt?.getTime() ?? null)) changed.push("distributed_date");
    if (changed.length === 0) return { ok: true as const, changed };
    if (changed.some((c) => c !== "notes")) {
      const [sent] = await tx
        .select({ id: unitDistributions.id })
        .from(unitDistributions)
        .where(
          and(
            eq(unitDistributions.slotId, unit.id),
            or(isNotNull(unitDistributions.claimedAt), and(inArray(unitDistributions.state, [...LIVE_STATES]), gt(unitDistributions.expiresAt, now))),
          ),
        );
      if (sent) return { ok: false as const, error: "This unit was sent to a student through their ticket, so the student and the date come from there. You can still change the notes." };
    }

    await tx
      .insert(portalUnitNotes)
      .values({ slotId: unit.id, partnerId: viewer.partnerId, ...next, updatedByMemberId: viewer.memberId, updatedAt: now })
      .onConflictDoUpdate({
        target: portalUnitNotes.slotId,
        set: { ...next, updatedByMemberId: viewer.memberId, updatedAt: now },
      });
    await portalAudit(tx, {
      partnerId: viewer.partnerId,
      actor: { kind: "member", memberId: viewer.memberId },
      action: "unit.updated",
      entityType: "unit",
      entityId: unit.id,
      metadata: { fields: changed.join(","), distributed: next.distributedAt !== null },
    });
    return { ok: true as const, changed };
  });
}
