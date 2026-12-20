import type { Database } from "@/lib/db";
import { portalAuditEvents } from "@/lib/db/schema";

/** A database or an open transaction: audit rows are written inside the change they record. */
export type Tx = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export type PortalActor =
  | { kind: "member"; memberId: string }
  | { kind: "admin"; userId: string }
  | { kind: "system" };

/**
 * One portal audit row. Written in the same transaction as the change, so a
 * change without its audit row cannot exist. Metadata must never hold an
 * email, a code, a token, a credential or a free text note.
 */
export async function portalAudit(
  tx: Tx,
  entry: {
    partnerId: string;
    actor: PortalActor;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  await tx.insert(portalAuditEvents).values({
    partnerId: entry.partnerId,
    actorKind: entry.actor.kind,
    actorMemberId: entry.actor.kind === "member" ? entry.actor.memberId : null,
    actorUserId: entry.actor.kind === "admin" ? entry.actor.userId : null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    metadata: entry.metadata ?? null,
  });
}
