import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerTicketCategories, supportServers, ticketConfirmations, unitDistributions } from "@/lib/db/schema";
import { portalAudit } from "@/lib/portal/audit";
import { failure } from "@/lib/support/reading";
import type { TicketReader } from "./reader";
import { LIVE_STATES } from "./state";
import { inspectTicket, openServer, type Inspection } from "./tickets";

/** Owner only: say who an unclear ticket belongs to, and take it back. The callers check the admin and the switch. */

export type Candidates = { ok: true; ticket: Pick<Inspection, "channelId" | "name" | "state" | "reason" | "evidenceHash" | "people"> } | { ok: false; error: string };

const GONE = "That ticket isn't open in an assigned category any more.";

async function liveTicket(db: Database, reader: TicketReader, serverId: string, channelId: string): Promise<{ ok: true; i: Inspection } | { ok: false; error: string }> {
  const [server] = await db.select().from(supportServers).where(eq(supportServers.id, serverId));
  if (!server) return { ok: false, error: GONE };
  const cats = await db.select({ id: partnerTicketCategories.categoryId }).from(partnerTicketCategories).where(eq(partnerTicketCategories.serverId, serverId));
  try {
    const ctx = await openServer(db, reader, server, cats.map((c) => c.id));
    const channel = ctx.tickets.find((c) => c.id === channelId);
    return channel ? { ok: true, i: await inspectTicket(ctx, channel) } : { ok: false, error: GONE };
  } catch (e) {
    console.error("ticket confirmation:", failure(e));
    return { ok: false, error: "Discord could not be read. Try again in a minute." };
  }
}

/** Who the owner can choose from: people with their own access to this ticket, read now. */
export async function confirmationCandidates(db: Database, reader: TicketReader, serverId: string, channelId: string): Promise<Candidates> {
  const t = await liveTicket(db, reader, serverId, channelId);
  if (!t.ok) return t;
  const { name, state, reason, evidenceHash, people } = t.i;
  return { ok: true, ticket: { channelId, name, state, reason, evidenceHash, people } };
}

export async function confirmStudent(
  db: Database,
  reader: TicketReader,
  input: { serverId: string; channelId: string; discordUserId: string; evidenceHash: string; actorUserId: string },
  now = new Date(),
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const t = await liveTicket(db, reader, input.serverId, input.channelId);
  if (!t.ok) return t;
  if (t.i.evidenceHash !== input.evidenceHash) return { ok: false, error: "This ticket changed while you were looking at it. Open it again and check." };
  if (t.i.state === "ready") return { ok: false, error: "This ticket is already clear. It doesn't need you." };
  if (t.i.state !== "confirm") return { ok: false, error: t.i.reason };
  const person = t.i.people.find((p) => p.id === input.discordUserId);
  if (!person) return { ok: false, error: "That person has no access of their own to this ticket." };
  return db.transaction(async (tx) => {
    await tx
      .update(ticketConfirmations)
      .set({ endedAt: now, endedReason: "confirmed_again", endedByUserId: input.actorUserId })
      .where(and(eq(ticketConfirmations.channelId, input.channelId), isNull(ticketConfirmations.endedAt)));
    const [row] = await tx
      .insert(ticketConfirmations)
      .values({
        serverId: input.serverId,
        channelId: input.channelId,
        discordUserId: person.id,
        discordName: person.name,
        evidenceHash: t.i.evidenceHash,
        reason: t.i.reason,
        confirmedByUserId: input.actorUserId,
        confirmedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: ticketConfirmations.id });
    return row ? { ok: true as const, id: row.id } : { ok: false as const, error: "Someone else just confirmed this ticket. Open it again." };
  });
}

/**
 * Takes a confirmation back. It said who the student is, so any send that
 * relied on it and was not opened yet stops with it. An opened one is left:
 * that student has already seen the details, and it can be stopped on its own.
 */
export async function revokeConfirmation(db: Database, id: string, actorUserId: string, now = new Date()): Promise<{ ok: true; stopped: number } | { ok: false; error: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(ticketConfirmations)
      .set({ endedAt: now, endedReason: "revoked", endedByUserId: actorUserId })
      .where(and(eq(ticketConfirmations.id, id), isNull(ticketConfirmations.endedAt)))
      .returning({ id: ticketConfirmations.id });
    if (!row) return { ok: false as const, error: "That confirmation already ended." };
    const stopped = await tx
      .update(unitDistributions)
      .set({ state: "revoked", endedAt: now, endedReason: "confirmation_revoked", endedByUserId: actorUserId })
      .where(and(eq(unitDistributions.confirmationId, id), inArray(unitDistributions.state, [...LIVE_STATES])))
      .returning({ partnerId: unitDistributions.partnerId, slotId: unitDistributions.slotId });
    for (const s of stopped) {
      await portalAudit(tx, { partnerId: s.partnerId, actor: { kind: "admin", userId: actorUserId }, action: "unit.send_revoked", entityType: "unit", entityId: s.slotId, metadata: { reason: "confirmation_revoked" } });
    }
    return { ok: true as const, stopped: stopped.length };
  });
}
