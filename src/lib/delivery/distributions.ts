import { and, count, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import {
  accountSlots,
  bulkPaymentLinks,
  bulkSales,
  partnerMembers,
  partners,
  portalUnitNotes,
  supportTickets,
  ticketConfirmations,
  ticketEvidence,
  unitDistributions,
} from "@/lib/db/schema";
import { portalAudit, type PortalActor, type Tx } from "@/lib/portal/audit";
import { brandFor } from "@/lib/portal/brand";
import { portalCan } from "@/lib/portal/permissions";
import { hashToken, type PortalViewer } from "@/lib/portal/sessions";
import { allowedUnit } from "@/lib/portal/unit-access";
import type { DiscordChannel } from "@/lib/support/discord";
import { failure, pool } from "@/lib/support/reading";
import { CLAIM_WINDOW_MS, NOTICE_SETTLE_MS } from "./config";
import { claimUrl, newToken, noticeTokens, type NoticeSender } from "./notice";
import { buildNotice } from "./notice-text";
import type { TicketReader } from "./reader";
import { effectiveState, LIVE_STATES, type SendState } from "./state";
import { idEnd, isDiscordId } from "./text";
import { inspectTicket, openServer, partnerServers, resolveStudent, type Resolved, type ServerContext } from "./tickets";

/**
 * Sending a received unit to one student's ticket. The organization always
 * comes from the signed-in member. Every change of state is one conditional
 * update, and the database itself allows one live send per unit, so two people
 * pressing at once can't both win. Discord is never called while a row is held.
 */

export type DeliveryDeps = { reader: TicketReader; sender: NoticeSender; now?: () => Date };

const LIVE = LIVE_STATES;

const NO_UNIT = "This unit can't be sent. It must be received, on a paid order, and not replaced or already opened by a student.";
const NO_TICKET = "That ticket isn't available. Refresh the list and pick again.";
const DISCORD_DOWN = "Discord could not be read. Nothing was sent. Try again in a minute.";
export const TICKETS_PER_PAGE = 6;

// ------------------------------------------------------------------ the ticket list

export type TicketOption = {
  channelId: string;
  ticket: string;
  openedAt: string;
  student: string | null;
  username: string | null;
  idEnd: string | null;
  canPick: boolean;
  /** Why it can't be picked, in plain words. */
  note: string | null;
  /** Units this student already has from this organization. */
  otherUnits: number;
  /** For a replacement: this is the student who had the original. */
  sameAsOriginal: boolean;
};
export type TicketList = { ok: true; tickets: TicketOption[]; total: number; page: number; pages: number } | { ok: false; error: string };

function noteFor(r: Resolved): string | null {
  if (r.student) return null;
  if (r.state === "waiting") return "Just opened. Try again in a few minutes.";
  if (r.state === "left") return "This student left the server. They need to come back and open a new ticket.";
  return "ACCSHOPP needs to confirm this student first.";
}

/** Units one student holds or was sent by this organization, other than this one. */
async function otherUnits(db: Tx, partnerId: string, discordId: string, exceptSlotId: string, now: Date): Promise<number> {
  const [{ n }] = await db
    .select({ n: count(sql`distinct ${unitDistributions.slotId}`) })
    .from(unitDistributions)
    .where(
      and(
        eq(unitDistributions.partnerId, partnerId),
        eq(unitDistributions.recipientDiscordId, discordId),
        ne(unitDistributions.slotId, exceptSlotId),
        or(isNotNull(unitDistributions.claimedAt), and(inArray(unitDistributions.state, [...LIVE]), sql`${unitDistributions.expiresAt} > ${now.toISOString()}::timestamptz`)),
      ),
    );
  return Number(n);
}

/** The student who opened the unit this one replaces, if any. */
async function originalSend(db: Tx, partnerId: string, slotId: string) {
  const [row] = await db
    .select({ id: unitDistributions.id, recipient: unitDistributions.recipientDiscordId })
    .from(accountSlots)
    .innerJoin(unitDistributions, eq(unitDistributions.slotId, accountSlots.replacesSlotId))
    .where(and(eq(accountSlots.id, slotId), eq(unitDistributions.partnerId, partnerId), isNotNull(unitDistributions.claimedAt)));
  return row ?? null;
}

/** The unit, if this member may send it now. The same conditions as opening its details. */
async function sendableUnit(db: Database, tx: Tx, viewer: PortalViewer, slotId: string) {
  const [row] = await tx
    .select({ slotId: accountSlots.id, stockAccountId: accountSlots.stockAccountId, businessName: partners.businessName, brand: partners.portalBrand, handedOnByHand: portalUnitNotes.distributedAt })
    .from(accountSlots)
    .innerJoin(bulkSales, eq(bulkSales.id, accountSlots.bulkSaleId))
    .innerJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
    .innerJoin(partners, eq(partners.id, bulkPaymentLinks.partnerId))
    .innerJoin(partnerMembers, eq(partnerMembers.partnerId, partners.id))
    .leftJoin(portalUnitNotes, eq(portalUnitNotes.slotId, accountSlots.id))
    .where(and(allowedUnit(db, viewer, slotId), isNotNull(accountSlots.stockAccountId)));
  return row ?? null;
}

const goodId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

export async function listTickets(db: Database, deps: Pick<DeliveryDeps, "reader" | "now">, viewer: PortalViewer, input: { slotId: unknown; q?: unknown; page?: unknown }): Promise<TicketList> {
  const now = deps.now?.() ?? new Date();
  if (!portalCan(viewer, "distribute_units") || !goodId(input.slotId)) return { ok: false, error: NO_UNIT };
  const slotId = input.slotId;
  if (!(await sendableUnit(db, db, viewer, slotId))) return { ok: false, error: NO_UNIT };
  const q = typeof input.q === "string" ? input.q.trim().toLowerCase().slice(0, 80) : "";
  const servers = await partnerServers(db, viewer.partnerId);
  if (!servers.length) return { ok: false, error: "No ticket categories are set up for your team yet. Ask ACCSHOPP." };
  const original = await originalSend(db, viewer.partnerId, slotId);

  let all: { ctx: ServerContext; channel: DiscordChannel }[] = [];
  try {
    for (const s of servers) {
      const ctx = await openServer(db, deps.reader, s.server, s.categories);
      all.push(...ctx.tickets.map((channel) => ({ ctx, channel })));
    }
  } catch (e) {
    console.error("ticket list:", failure(e));
    return { ok: false, error: DISCORD_DOWN };
  }

  // Names already on file make the search possible without asking Discord about
  // every ticket. They only decide which rows to look at: each row shown is
  // then checked live, and only that check says who the student is.
  const ids = all.map((t) => t.channel.id);
  const known = new Map<string, { name: string; student: string | null }>();
  if (ids.length) {
    for (const r of await db.select({ id: supportTickets.channelId, name: supportTickets.openerName, student: supportTickets.openerId }).from(supportTickets).where(inArray(supportTickets.channelId, ids))) known.set(r.id, { name: r.name ?? "", student: r.student });
    for (const r of await db.select({ id: ticketEvidence.channelId, name: ticketEvidence.studentName, student: ticketEvidence.studentId }).from(ticketEvidence).where(inArray(ticketEvidence.channelId, ids))) if (r.name) known.set(r.id, { name: `${r.name} ${known.get(r.id)?.name ?? ""}`, student: r.student });
  }
  if (q) all = all.filter((t) => `${t.channel.name} ${known.get(t.channel.id)?.name ?? ""}`.toLowerCase().includes(q));
  if (original) all.sort((a, b) => Number(known.get(b.channel.id)?.student === original.recipient) - Number(known.get(a.channel.id)?.student === original.recipient));

  const pages = Math.max(1, Math.ceil(all.length / TICKETS_PER_PAGE));
  const page = Math.min(Math.max(1, Math.floor(Number(input.page)) || 1), pages);
  const tickets = await pool(all.slice((page - 1) * TICKETS_PER_PAGE, page * TICKETS_PER_PAGE), 3, async ({ ctx, channel }): Promise<TicketOption> => {
    try {
      const r = await resolveStudent(db, ctx, await inspectTicket(ctx, channel), now);
      return {
        channelId: r.channelId,
        ticket: r.name,
        openedAt: r.openedAt.toISOString(),
        student: r.student?.name ?? r.studentName,
        username: r.student?.username ?? r.studentUsername,
        idEnd: r.student ? idEnd(r.student.id) : null,
        canPick: Boolean(r.student),
        note: noteFor(r),
        otherUnits: r.student ? await otherUnits(db, viewer.partnerId, r.student.id, slotId, now) : 0,
        sameAsOriginal: Boolean(original && r.student?.id === original.recipient),
      };
    } catch (e) {
      console.error("ticket list, one ticket not read:", failure(e));
      return { channelId: channel.id, ticket: channel.name.slice(0, 100), openedAt: new Date(0).toISOString(), student: null, username: null, idEnd: null, canPick: false, note: "Discord did not answer for this ticket. Search again in a minute.", otherUnits: 0, sameAsOriginal: false };
    }
  });
  // The ones that can be chosen come first on the page.
  tickets.sort((a, b) => Number(b.canPick) - Number(a.canPick));
  return { ok: true, tickets, total: all.length, page, pages };
}

// ------------------------------------------------------------------ one send

export type SendInput = {
  slotId: unknown;
  channelId: unknown;
  /** The end of the id the member saw and agreed to. A ticket whose student changed since is refused. */
  idEnd: unknown;
  requestKey: unknown;
  /** The member saw that this student already has other units. */
  severalOk?: unknown;
  /** The member saw that this is not the student who had the original unit. */
  differentOk?: unknown;
};
export type SendOutcome =
  | { ok: true; id: string; state: SendState }
  | { ok: false; error: string; ask?: "several" | "different" };

/** Starts one send and posts its notice. The same request key always answers with the same send. */
export async function distributeUnit(db: Database, deps: DeliveryDeps, viewer: PortalViewer, input: SendInput): Promise<SendOutcome> {
  const clock = deps.now ?? (() => new Date());
  if (!portalCan(viewer, "distribute_units")) return { ok: false, error: "Not allowed." };
  const { slotId, channelId, requestKey } = input;
  if (!goodId(slotId)) return { ok: false, error: NO_UNIT };
  if (!isDiscordId(channelId)) return { ok: false, error: NO_TICKET };
  if (typeof requestKey !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(requestKey)) return { ok: false, error: "Refresh the page and try again." };

  const again = await byRequestKey(db, viewer.partnerId, requestKey, slotId, channelId, clock());
  if (again) return again;
  if (!(await sendableUnit(db, db, viewer, slotId))) return { ok: false, error: NO_UNIT };

  // Asked again at the moment of the click, never taken from the list.
  let found: { ctx: ServerContext; r: Resolved } | null = null;
  try {
    for (const s of await partnerServers(db, viewer.partnerId)) {
      const ctx = await openServer(db, deps.reader, s.server, s.categories);
      const channel = ctx.tickets.find((c) => c.id === channelId);
      if (channel) found = { ctx, r: await resolveStudent(db, ctx, await inspectTicket(ctx, channel), clock()) };
    }
  } catch (e) {
    console.error("send, ticket not read:", failure(e));
    return { ok: false, error: DISCORD_DOWN };
  }
  if (!found) return { ok: false, error: NO_TICKET };
  const { ctx, r } = found;
  if (!r.student) return { ok: false, error: noteFor(r) ?? NO_TICKET };
  const student = r.student;
  if (input.idEnd !== idEnd(student.id)) return { ok: false, error: "The student on this ticket changed. Refresh the list and check again." };

  const token = newToken();
  const now = clock();
  const made = await db
    .transaction(async (tx): Promise<{ ok: true; id: string; partnerName: string } | (SendOutcome & { ok: false })> => {
      // The unit is held still, so a replacement or another send of it waits or is seen.
      await tx.select({ id: accountSlots.id }).from(accountSlots).where(eq(accountSlots.id, slotId)).for("update");
      await tx.select({ id: partnerMembers.id }).from(partnerMembers).where(eq(partnerMembers.id, viewer.memberId)).for("share");
      const unit = await sendableUnit(db, tx, viewer, slotId);
      if (!unit) return { ok: false, error: NO_UNIT };
      if (unit.handedOnByHand) return { ok: false, error: "This unit already has a distributed date typed in. Clear it under Edit first if it was not handed on." };
      if (r.confirmationId) {
        const [c] = await tx.select({ id: ticketConfirmations.id }).from(ticketConfirmations).where(and(eq(ticketConfirmations.id, r.confirmationId), isNull(ticketConfirmations.endedAt))).for("share");
        if (!c) return { ok: false, error: "ACCSHOPP took back the confirmation for this student." };
      }
      await expireSends(tx, now, slotId);
      const [live] = await tx
        .select({ by: partnerMembers.displayName, student: unitDistributions.recipientName })
        .from(unitDistributions)
        .innerJoin(partnerMembers, eq(partnerMembers.id, unitDistributions.createdByMemberId))
        .where(and(eq(unitDistributions.slotId, slotId), inArray(unitDistributions.state, [...LIVE])));
      if (live) return { ok: false, error: `${live.by} already sent this unit to ${live.student}.` };

      // One send at a time per student, so two units sent together still ask about the other one.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`unit-student:${viewer.partnerId}:${student.id}`}, 0))`);
      const original = await originalSend(tx, viewer.partnerId, slotId);
      if (original && original.recipient !== student.id && input.differentOk !== true) return { ok: false, ask: "different", error: "This unit replaces one that another student had." };
      const more = await otherUnits(tx, viewer.partnerId, student.id, slotId, now);
      if (more > 0 && input.severalOk !== true) return { ok: false, ask: "several", error: `${student.name} already has ${more === 1 ? "another unit" : `${more} other units`} from your team.` };

      const [row] = await tx
        .insert(unitDistributions)
        .values({
          slotId,
          stockAccountId: unit.stockAccountId!,
          partnerId: viewer.partnerId,
          serverId: ctx.server.id,
          channelId,
          ticketName: r.name,
          recipientDiscordId: student.id,
          recipientName: student.name,
          evidenceHash: r.evidenceHash,
          confirmationId: r.confirmationId,
          state: "selected",
          requestKey,
          originalDistributionId: original?.id ?? null,
          createdByMemberId: viewer.memberId,
          createdAt: now,
          noticeTokenHash: hashToken(token),
          expiresAt: new Date(now.getTime() + CLAIM_WINDOW_MS),
        })
        .returning({ id: unitDistributions.id });
      await portalAudit(tx, {
        partnerId: viewer.partnerId,
        actor: { kind: "member", memberId: viewer.memberId },
        action: "unit.student_selected",
        entityType: "unit",
        entityId: slotId,
        metadata: { distributionId: row.id, confirmedByOwner: Boolean(r.confirmationId), severalUnits: more > 0, differentStudent: Boolean(original && original.recipient !== student.id) },
      });
      return { ok: true, id: row.id, partnerName: brandFor(unit.brand, unit.businessName).displayName };
    })
    .catch((e) => {
      // Two presses at the same instant: the unique indexes let one through.
      if (uniqueViolation(e)) return null;
      throw e;
    });
  if (!made) return (await byRequestKey(db, viewer.partnerId, requestKey, slotId, channelId, clock())) ?? { ok: false, error: "Someone on your team just sent this unit. Refresh to see it." };
  // A double click waits for its twin and then finds it already sent: that is the same send, not a refusal.
  if (!made.ok) return (await byRequestKey(db, viewer.partnerId, requestKey, slotId, channelId, clock())) ?? made;

  // From here on the send is on record, so whatever Discord does it can be found again.
  const [started] = await db
    .update(unitDistributions)
    .set({ state: "notifying", noticeStartedAt: clock() })
    .where(and(eq(unitDistributions.id, made.id), eq(unitDistributions.state, "selected")))
    .returning({ id: unitDistributions.id });
  if (started) {
    const notice = buildNotice({ partnerName: made.partnerName, recipientDiscordId: student.id, url: claimUrl(token), nonce: hashToken(made.id).slice(0, 24) });
    const sent = await deps.sender.send(channelId, notice).catch(() => ({ result: "unknown" as const, error: "Discord did not answer" }));
    if (sent.result === "sent") await noticeArrived(db, made.id, sent.messageId, clock());
    else if (sent.result === "refused") await noticeFailed(db, made.id, sent.error, clock());
    else await db.update(unitDistributions).set({ noticeError: sent.error }).where(eq(unitDistributions.id, made.id));
  }
  const [d] = await db.select().from(unitDistributions).where(eq(unitDistributions.id, made.id));
  return { ok: true, id: d.id, state: effectiveState(d, clock()) };
}

function uniqueViolation(e: unknown): boolean {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.code === "23505" || x?.cause?.code === "23505";
}

async function byRequestKey(db: Database, partnerId: string, key: string, slotId: string, channelId: string, now: Date): Promise<SendOutcome | null> {
  const [d] = await db.select().from(unitDistributions).where(and(eq(unitDistributions.partnerId, partnerId), eq(unitDistributions.requestKey, key)));
  if (!d) return null;
  if (d.slotId !== slotId || d.channelId !== channelId) return { ok: false, error: "Refresh the page and try again." };
  return { ok: true, id: d.id, state: effectiveState(d, now) };
}

/** Discord's message id is the only proof of a notice. A student who was faster, or a revoke, keeps its state. */
async function noticeArrived(db: Database, id: string, messageId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(unitDistributions).where(eq(unitDistributions.id, id)).for("update");
    if (!d || d.noticeMessageId) return;
    const waiting = d.state === "notifying";
    await tx
      .update(unitDistributions)
      .set({ noticeMessageId: messageId, notifiedAt: now, noticeError: null, ...(waiting ? { state: "notified", expiresAt: new Date(now.getTime() + CLAIM_WINDOW_MS) } : {}) })
      .where(eq(unitDistributions.id, id));
    await portalAudit(tx, { partnerId: d.partnerId, actor: { kind: "system" }, action: "unit.student_notified", entityType: "unit", entityId: d.slotId, metadata: { distributionId: id } });
  });
}

async function noticeFailed(db: Database, id: string, error: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [d] = await tx
      .update(unitDistributions)
      .set({ state: "failed", noticeError: error, endedAt: now, endedReason: "not_sent" })
      .where(and(eq(unitDistributions.id, id), inArray(unitDistributions.state, ["selected", "notifying"])))
      .returning({ partnerId: unitDistributions.partnerId, slotId: unitDistributions.slotId });
    if (d) await portalAudit(tx, { partnerId: d.partnerId, actor: { kind: "system" }, action: "unit.send_failed", entityType: "unit", entityId: d.slotId, metadata: { distributionId: id, error } });
  });
}

/** Marks sends nobody opened in time, so the unit can be sent again. */
export async function expireSends(tx: Tx, now: Date, slotId?: string): Promise<number> {
  const rows = await tx
    .update(unitDistributions)
    .set({ state: "expired", endedAt: now, endedReason: "not_opened" })
    .where(and(inArray(unitDistributions.state, [...LIVE]), lte(unitDistributions.expiresAt, now), slotId ? eq(unitDistributions.slotId, slotId) : undefined))
    .returning({ id: unitDistributions.id, partnerId: unitDistributions.partnerId, slotId: unitDistributions.slotId });
  for (const d of rows) await portalAudit(tx, { partnerId: d.partnerId, actor: { kind: "system" }, action: "unit.send_expired", entityType: "unit", entityId: d.slotId, metadata: { distributionId: d.id } });
  return rows.length;
}

/** Stops a send. Before it was opened the unit can be sent again; after that only further openings stop. */
export async function revokeSend(
  db: Database,
  id: string,
  by: { viewer: PortalViewer } | { adminUserId: string },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  if ("viewer" in by && !portalCan(by.viewer, "distribute_units")) return { ok: false, error: "Not allowed." };
  return db.transaction(async (tx) => {
    const member = "viewer" in by ? by.viewer : null;
    if (member) {
      const [m] = await tx.select({ id: partnerMembers.id }).from(partnerMembers).where(and(eq(partnerMembers.id, member.memberId), eq(partnerMembers.partnerId, member.partnerId), eq(partnerMembers.status, "active"))).for("share");
      if (!m) return { ok: false as const, error: "Not allowed." };
    }
    const [d] = await tx
      .update(unitDistributions)
      .set({ state: "revoked", endedAt: now, endedReason: member ? "partner" : "accshopp", endedByMemberId: member?.memberId ?? null, endedByUserId: "adminUserId" in by ? by.adminUserId : null })
      .where(and(eq(unitDistributions.id, id), inArray(unitDistributions.state, [...LIVE, "claimed"]), member ? eq(unitDistributions.partnerId, member.partnerId) : undefined))
      .returning({ partnerId: unitDistributions.partnerId, slotId: unitDistributions.slotId, claimedAt: unitDistributions.claimedAt });
    if (!d) return { ok: false as const, error: "That send isn't open any more. Refresh to see where it stands." };
    const actor: PortalActor = member ? { kind: "member", memberId: member.memberId } : { kind: "admin", userId: (by as { adminUserId: string }).adminUserId };
    await portalAudit(tx, { partnerId: d.partnerId, actor, action: "unit.send_revoked", entityType: "unit", entityId: d.slotId, metadata: { distributionId: id, afterOpening: Boolean(d.claimedAt) } });
    return { ok: true as const };
  });
}

/**
 * A notice whose fate is unknown: read the ticket and look for our own message
 * with this send's link on it. Found: it was sent. A complete read without it,
 * after a short wait: it was not. Anything less is left as it is.
 */
export async function settleNotice(db: Database, deps: Pick<DeliveryDeps, "reader" | "now">, id: string, viewer?: PortalViewer): Promise<SendState | null> {
  const now = deps.now?.() ?? new Date();
  const [d] = await db.select().from(unitDistributions).where(and(eq(unitDistributions.id, id), viewer ? eq(unitDistributions.partnerId, viewer.partnerId) : undefined));
  if (!d) return null;
  if (d.state !== "selected" && d.state !== "notifying") return effectiveState(d, now);
  const from = d.createdAt.getTime() - 60_000;
  try {
    const me = await deps.reader.botUser();
    let after = String((BigInt(from) - BigInt(1420070400000)) << BigInt(22));
    let complete = false;
    for (let pageNo = 0; pageNo < 10 && !complete; pageNo++) {
      const msgs = await deps.reader.channelMessages(d.channelId, after);
      const ours = msgs.find((m) => noticeTokens(m, me.id).some((t) => hashToken(t) === d.noticeTokenHash));
      if (ours) {
        await noticeArrived(db, d.id, ours.id, now);
        break;
      }
      complete = msgs.length < 100;
      if (msgs.length) after = msgs[msgs.length - 1].id;
    }
    if (complete && now.getTime() - (d.noticeStartedAt ?? d.createdAt).getTime() >= NOTICE_SETTLE_MS) await noticeFailed(db, d.id, "Not found in the ticket", now);
  } catch (e) {
    console.error("notice check:", failure(e));
  }
  const [after2] = await db.select().from(unitDistributions).where(eq(unitDistributions.id, d.id));
  return effectiveState(after2, now);
}

/** Nightly housekeeping for sends: settle what is unknown, expire what nobody opened. One failure never stops the rest. */
export async function tidySends(db: Database, deps: Pick<DeliveryDeps, "reader" | "now">): Promise<{ settled: number; expired: number; failed: number }> {
  const now = deps.now?.() ?? new Date();
  const out = { settled: 0, expired: 0, failed: 0 };
  const unknown = await db.select({ id: unitDistributions.id }).from(unitDistributions).where(inArray(unitDistributions.state, ["selected", "notifying"])).limit(50);
  for (const u of unknown) {
    try {
      const s = await settleNotice(db, deps, u.id);
      if (s === "notified" || s === "failed") out.settled++;
    } catch {
      out.failed++;
    }
  }
  out.expired = await db.transaction((tx) => expireSends(tx, now));
  return out;
}

// ------------------------------------------------------------------ what a send looks like

export type SendView = {
  id: string;
  state: SendState;
  student: string;
  idEnd: string;
  ticket: string;
  sentBy: string;
  createdAt: string;
  notifiedAt: string | null;
  expiresAt: string;
  claimedAt: string | null;
  claimedName: string | null;
  accessEndsAt: string | null;
  endedAt: string | null;
  endedReason: string | null;
  problem: string | null;
};

/** Every send of one unit, newest first, for its own organization or the owner. No link and no token. */
export async function sendsOf(db: Database, where: { partnerId?: string; slotId?: string; limit?: number }, now = new Date()): Promise<(SendView & { slotId: string; partnerId: string })[]> {
  const rows = await db
    .select({ d: unitDistributions, by: partnerMembers.displayName })
    .from(unitDistributions)
    .innerJoin(partnerMembers, eq(partnerMembers.id, unitDistributions.createdByMemberId))
    .where(and(where.partnerId ? eq(unitDistributions.partnerId, where.partnerId) : undefined, where.slotId ? eq(unitDistributions.slotId, where.slotId) : undefined))
    .orderBy(desc(unitDistributions.createdAt), desc(unitDistributions.id))
    .limit(where.limit ?? 50);
  const iso = (x: Date | null) => x?.toISOString() ?? null;
  return rows.map(({ d, by }) => ({
    id: d.id,
    slotId: d.slotId,
    partnerId: d.partnerId,
    state: effectiveState(d, now),
    student: d.recipientName,
    idEnd: idEnd(d.recipientDiscordId),
    ticket: d.ticketName,
    sentBy: by,
    createdAt: d.createdAt.toISOString(),
    notifiedAt: iso(d.notifiedAt),
    expiresAt: d.expiresAt.toISOString(),
    claimedAt: iso(d.claimedAt),
    claimedName: d.claimedName,
    accessEndsAt: iso(d.accessEndsAt),
    endedAt: iso(d.endedAt),
    endedReason: d.endedReason,
    problem: d.state === "claimed" || d.state === "notified" ? null : d.noticeError,
  }));
}

/** Whether the partner can start a new send of this unit now, by the unit's own facts. */
export async function canSend(db: Database, viewer: PortalViewer, slotId: string): Promise<boolean> {
  return portalCan(viewer, "distribute_units") && goodId(slotId) && Boolean(await sendableUnit(db, db, viewer, slotId));
}
