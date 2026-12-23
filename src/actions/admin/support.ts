"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { supportDrafts, supportKnowledge, supportMessages, supportServers, supportTickets } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { botGuilds, guildChannels, guildRoles } from "@/lib/support/discord";
import { deliver, skipWaitingMessages } from "@/lib/support/poll";
import { checkEveryTicket } from "@/lib/support/ticket-preview";
import { looksSensitive, mentionsWarrantyTerms, redact } from "@/lib/support/redact";
import type { ActionResult } from "./orders";

const done = (): ActionResult => {
  revalidatePath("/admin/support", "layout");
  return { ok: true };
};

/** Send an AI reply (as written, or edited) into the Discord ticket. An edit becomes a lesson waiting for approval. */
export async function approveDraft(draftId: string, body: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const text = String(body ?? "").trim();
  if (!text) return { ok: false, error: "The reply is empty." };
  if (text.length > 1900) return { ok: false, error: "Keep the reply under 1,900 characters." };
  const [draft] = await db
    .update(supportDrafts)
    .set({ status: "sending" })
    .where(and(eq(supportDrafts.id, draftId), eq(supportDrafts.status, "pending")))
    .returning();
  if (!draft) return { ok: false, error: "This reply was already sent or replaced." };
  const ticket = await db.query.supportTickets.findFirst({ where: eq(supportTickets.id, draft.ticketId) });
  if (!ticket || ticket.status === "resolved") {
    await db.update(supportDrafts).set({ status: "superseded" }).where(eq(supportDrafts.id, draftId));
    return { ok: false, error: "That ticket is closed." };
  }
  const edited = text !== draft.body.trim();
  try {
    await db.update(supportDrafts).set({ edited }).where(eq(supportDrafts.id, draftId));
    await deliver(draftId, ticket, text, admin.id);
  } catch {
    await db.update(supportDrafts).set({ status: "pending" }).where(eq(supportDrafts.id, draftId));
    return { ok: false, error: "Discord did not accept the message. Try again in a minute." };
  }
  if (edited && !looksSensitive(text) && !/warrant/i.test(text)) {
    const [asked] = await db
      .select({ content: supportMessages.content })
      .from(supportMessages)
      .where(eq(supportMessages.discordMessageId, draft.replyToMessageId));
    await db.insert(supportKnowledge).values({
      kind: "example",
      title: `Your corrected reply${draft.category ? ` (${draft.category.replace("_", " ")})` : ""}`,
      body: `Student wrote: ${redact(asked?.content ?? "").slice(0, 800)}\n\nGood reply: ${redact(text)}`,
      status: "pending",
      source: "correction",
      sourceTicketId: ticket.id,
    });
  }
  await audit({ actorUserId: admin.id, action: "support.reply_sent", entityType: "support_ticket", entityId: ticket.id, metadata: { draftId, edited } });
  return done();
}

export async function rejectDraft(draftId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  await db
    .update(supportDrafts)
    .set({ status: "rejected", decidedBy: admin.id, decidedAt: new Date() })
    .where(and(eq(supportDrafts.id, draftId), eq(supportDrafts.status, "pending")));
  return done();
}

/** Pause: the AI stops answering this ticket (you are handling it). Resume hands it back. */
export async function setTicketPaused(ticketId: string, paused: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  const ticket = await db.query.supportTickets.findFirst({ where: eq(supportTickets.id, ticketId) });
  if (!ticket) return { ok: false, error: "Ticket not found." };
  await db
    .update(supportTickets)
    .set(
      paused
        ? { aiPaused: true, pauseReason: "Paused by you", humanJoined: true }
        : { aiPaused: false, pauseReason: null, status: ticket.status === "resolved" ? "resolved" : "active" },
    )
    .where(eq(supportTickets.id, ticketId));
  if (paused) {
    await db.update(supportDrafts).set({ status: "superseded" }).where(and(eq(supportDrafts.ticketId, ticketId), eq(supportDrafts.status, "pending")));
  } else if (ticket.status !== "resolved") {
    await skipWaitingMessages([ticketId]);
  }
  await audit({ actorUserId: admin.id, action: paused ? "support.ticket_paused" : "support.ticket_resumed", entityType: "support_ticket", entityId: ticketId });
  return done();
}

/**
 * Bulk "Hand back to the bot": the same as Resume on each ticket. Pass ticket ids, or "all" for every
 * open ticket a person has. Closed tickets are never touched or reopened.
 */
export async function handBackTickets(ids: string[] | "all"): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (ids !== "all" && (!Array.isArray(ids) || ids.length === 0)) return { ok: false, error: "Pick at least one ticket." };
  const held = or(eq(supportTickets.aiPaused, true), eq(supportTickets.status, "escalated"));
  const rows = await db
    .update(supportTickets)
    .set({ aiPaused: false, pauseReason: null, status: "active" })
    .where(and(ne(supportTickets.status, "resolved"), held, ids === "all" ? undefined : inArray(supportTickets.id, ids.slice(0, 500).map(String))))
    .returning({ id: supportTickets.id });
  await skipWaitingMessages(rows.map((r) => r.id));
  for (const r of rows) {
    await audit({ actorUserId: admin.id, action: "support.ticket_resumed", entityType: "support_ticket", entityId: r.id, metadata: { bulk: ids === "all" ? "all" : "selected" } });
  }
  revalidatePath("/admin/support", "layout");
  return { ok: true };
}

export async function resolveTicket(ticketId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  await db.update(supportTickets).set({ status: "resolved", resolvedAt: new Date(), aiPaused: true, pauseReason: "Marked solved" }).where(eq(supportTickets.id, ticketId));
  await db.update(supportDrafts).set({ status: "superseded" }).where(and(eq(supportDrafts.ticketId, ticketId), eq(supportDrafts.status, "pending")));
  await audit({ actorUserId: admin.id, action: "support.ticket_resolved", entityType: "support_ticket", entityId: ticketId });
  return done();
}

// ---------------------------------------------------------------- knowledge

const KINDS = ["instruction", "faq", "guide", "example"];

export async function saveKnowledge(input: { id?: string; kind: string; title: string; body: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const kind = KINDS.includes(input.kind) ? input.kind : "faq";
  const title = String(input.title ?? "").trim().slice(0, 120);
  const body = String(input.body ?? "").trim().slice(0, 8000);
  if (!title || !body) return { ok: false, error: "Add a title and the text." };
  if (looksSensitive(body)) return { ok: false, error: "Remove passwords, codes, emails or phone numbers first." };
  if (mentionsWarrantyTerms(`${title}
${body}`)) return { ok: false, error: "Warranty terms stay private and can't go into the bot's knowledge. Remove them first." };
  if (input.id) {
    await db.update(supportKnowledge).set({ kind, title, body, updatedAt: new Date() }).where(eq(supportKnowledge.id, input.id));
  } else {
    // Written by the owner, so it is approved straight away.
    await db.insert(supportKnowledge).values({ kind, title, body, status: "approved", source: "manual" });
  }
  await audit({ actorUserId: admin.id, action: "support.knowledge_saved", entityType: "support_knowledge", entityId: input.id ?? null, metadata: { title } });
  return done();
}

export async function setKnowledgeStatus(id: string, status: "approved" | "archived"): Promise<ActionResult> {
  const admin = await requireAdmin();
  await db.update(supportKnowledge).set({ status, updatedAt: new Date() }).where(eq(supportKnowledge.id, id));
  await audit({ actorUserId: admin.id, action: `support.knowledge_${status}`, entityType: "support_knowledge", entityId: id });
  return done();
}

// ---------------------------------------------------------------- servers

/** Add every Discord server the bot has been invited to (all start switched off). */
export async function syncServers(): Promise<ActionResult> {
  await requireAdmin();
  try {
    for (const g of await botGuilds()) {
      await db
        .insert(supportServers)
        .values({ guildId: g.id, name: g.name })
        .onConflictDoUpdate({ target: supportServers.guildId, set: { name: g.name } });
    }
  } catch {
    return { ok: false, error: "Could not reach Discord. Check the bot is still in the server." };
  }
  return done();
}

export async function setServerMode(serverId: string, mode: "off" | "draft" | "auto"): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!["off", "draft", "auto"].includes(mode)) return { ok: false, error: "Unknown mode." };
  const server = await db.query.supportServers.findFirst({ where: eq(supportServers.id, serverId) });
  if (!server) return { ok: false, error: "Server not found." };
  if (mode !== "off" && !server.ticketCategoryIds.length) return { ok: false, error: "Pick the ticket category in Settings first." };
  await db.update(supportServers).set({ mode }).where(eq(supportServers.id, serverId));
  await audit({ actorUserId: admin.id, action: "support.mode_changed", entityType: "support_server", entityId: serverId, metadata: { mode } });
  return done();
}

export async function saveServerSetup(serverId: string, ticketCategoryIds: string[], staffRoleIds: string[], ticketPrefix = ""): Promise<ActionResult> {
  const admin = await requireAdmin();
  const clean = (a: string[]) => [...new Set((a ?? []).map(String).filter((x) => /^\d{5,25}$/.test(x)))];
  await db.update(supportServers).set({ ticketCategoryIds: clean(ticketCategoryIds), staffRoleIds: clean(staffRoleIds), ticketPrefix: String(ticketPrefix ?? "").trim().slice(0, 40) }).where(eq(supportServers.id, serverId));
  await audit({ actorUserId: admin.id, action: "support.server_setup", entityType: "support_server", entityId: serverId });
  return done();
}

/** Counts for the ticket preview. Reads Discord, saves nothing. */
export async function checkTickets(serverId: string) {
  await requireAdmin();
  return checkEveryTicket(String(serverId));
}

/** What the bot can see in a server right now: categories (with channel counts) and roles. */
export async function serverLayout(guildId: string): Promise<{ categories: { id: string; name: string; channels: number }[]; roles: { id: string; name: string }[] } | null> {
  await requireAdmin();
  try {
    const [channels, roles] = await Promise.all([guildChannels(guildId), guildRoles(guildId)]);
    const categories = channels
      .filter((c) => c.type === 4)
      .map((c) => ({ id: c.id, name: c.name, channels: channels.filter((x) => x.parent_id === c.id).length }));
    return { categories, roles: roles.filter((r) => !r.managed && r.name !== "@everyone").map((r) => ({ id: r.id, name: r.name })) };
  } catch {
    return null;
  }
}
