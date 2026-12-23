import { and, desc, eq, gte, inArray, ne, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { supportDrafts, supportKnowledge, supportMessages, supportServers, supportTickets } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { deliveryNoticeIds, unitSentInTicket } from "@/lib/delivery/notice";
import { sendPushToAdmins } from "@/lib/push/send";
import { ALWAYS_HUMAN, CATEGORY_LABELS, decide, suggestLesson, type TranscriptLine } from "./ai";
import { botConfigured, botUser, channelMessages, displayName, dmUser, guildChannels, guildMember, sendMessage, type DiscordMessage } from "./discord";
import { looksSensitive, redact } from "./redact";

const MAX_TICKETS_PER_RUN = 150;
const SWEEP_TIME_BUDGET_MS = 45_000; // stay inside the route's 60 s limit; the rest wait for the next run
const MAX_DECISIONS_PER_RUN = 6;
const SETTLE_MS = 20_000; // let a student finish typing before answering

/** Sent when the bot cannot help, so the student knows a person is coming. Fixed wording, never AI written. */
export const HANDOFF_MESSAGE = "Thanks for the details. This one needs a person, so I've passed it to Aashir. He'll reach out to you right here as soon as he can.";

type Server = typeof supportServers.$inferSelect;
type Ticket = typeof supportTickets.$inferSelect;

/** Discord ids carry their creation time. */
export const snowflakeDate = (id: string) => new Date(Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000)));

export interface PollReport {
  servers: number;
  tickets: number;
  newMessages: number;
  decisions: number;
  sent: number;
  drafts: number;
  escalated: number;
  closed: number;
  lessons: number;
  errors: string[];
}

/** Approved knowledge, oldest first (stable order keeps the prompt cache warm). */
export async function approvedKnowledge() {
  return db
    .select({ kind: supportKnowledge.kind, title: supportKnowledge.title, body: supportKnowledge.body })
    .from(supportKnowledge)
    .where(eq(supportKnowledge.status, "approved"))
    .orderBy(supportKnowledge.createdAt);
}

export async function transcript(ticketId: string): Promise<TranscriptLine[]> {
  const rows = await db
    .select()
    .from(supportMessages)
    .where(eq(supportMessages.ticketId, ticketId))
    .orderBy(desc(supportMessages.sentAt))
    .limit(40);
  return rows.reverse().map((m) => ({ role: m.role, name: m.authorName, content: m.content, attachments: m.attachments }));
}

/** DM the team on Discord. Best effort: a failed DM never stops the sweep. */
async function alertTeam(content: string, report: PollReport) {
  const ids = env.SUPPORT_ALERT_DISCORD_USER_IDS.split(",").map((x) => x.trim()).filter(Boolean);
  for (const id of ids) {
    try {
      await dmUser(id, content);
    } catch (err) {
      report.errors.push(`dm ${id}: ${(err as Error).message}`);
    }
  }
}

const ticketLink = (server: Server, ticket: Pick<Ticket, "channelId">) => `https://discord.com/channels/${server.guildId}/${ticket.channelId}`;

/** One sweep: read new ticket messages, write or send replies, close tickets that are gone. Called by the cron. */
export async function runSupportPoll(): Promise<PollReport> {
  const report: PollReport = { servers: 0, tickets: 0, newMessages: 0, decisions: 0, sent: 0, drafts: 0, escalated: 0, closed: 0, lessons: 0, errors: [] };
  if (!botConfigured()) return report;
  const servers = await db.select().from(supportServers).where(ne(supportServers.mode, "off"));
  if (!servers.length) return report;

  const me = await botUser();
  const [used] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(supportDrafts)
    .where(gte(supportDrafts.createdAt, new Date(Date.now() - 86_400_000)));
  let budget = Math.max(0, Math.min(MAX_DECISIONS_PER_RUN, env.SUPPORT_BOT_DAILY_LIMIT - (used?.n ?? 0)));
  const knowledge = await approvedKnowledge();

  for (const server of servers) {
    report.servers++;
    try {
      budget = await sweepServer(server, me.id, knowledge, budget, report);
    } catch (err) {
      report.errors.push(`${server.name}: ${(err as Error).message}`);
    }
  }

  // Lessons from closed tickets, for the owner to approve.
  const toLearn = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.status, "resolved"), eq(supportTickets.learned, false)))
    .limit(2);
  for (const t of toLearn) {
    await db.update(supportTickets).set({ learned: true }).where(eq(supportTickets.id, t.id));
    const lines = await transcript(t.id);
    if (lines.filter((l) => l.role === "student").length < 2 || !env.ANTHROPIC_API_KEY) continue;
    try {
      const lesson = await suggestLesson(lines);
      if (lesson) {
        await db.insert(supportKnowledge).values({ kind: "example", title: lesson.title, body: redact(lesson.body), status: "pending", source: "ticket", sourceTicketId: t.id });
        report.lessons++;
      }
    } catch (err) {
      report.errors.push(`lesson: ${(err as Error).message}`);
    }
  }
  return report;
}

async function sweepServer(server: Server, botId: string, knowledge: Awaited<ReturnType<typeof approvedKnowledge>>, budget: number, report: PollReport): Promise<number> {
  if (!server.ticketCategoryIds.length) return budget;
  const channels = (await guildChannels(server.guildId)).filter(
    (c) => c.type === 0 && c.parent_id && server.ticketCategoryIds.includes(c.parent_id) && (!server.ticketPrefix || c.name.startsWith(server.ticketPrefix)),
  );
  const liveIds = channels.map((c) => c.id);

  // Tickets whose channel is gone were closed in Discord.
  const gone = await db
    .update(supportTickets)
    .set({ status: "resolved", resolvedAt: new Date(), aiPaused: true, pauseReason: "Ticket closed" })
    .where(
      and(
        eq(supportTickets.serverId, server.id),
        ne(supportTickets.status, "resolved"),
        liveIds.length ? notInArray(supportTickets.channelId, liveIds) : undefined,
      ),
    )
    .returning({ id: supportTickets.id });
  if (gone.length) {
    report.closed += gone.length;
    await db
      .update(supportDrafts)
      .set({ status: "superseded" })
      .where(and(inArray(supportDrafts.ticketId, gone.map((g) => g.id)), eq(supportDrafts.status, "pending")));
  }

  const memberRoles = new Map<string, string[]>();
  const rolesOf = async (userId: string) => {
    if (!memberRoles.has(userId)) {
      try {
        memberRoles.set(userId, (await guildMember(server.guildId, userId)).roles);
      } catch {
        memberRoles.set(userId, []);
      }
    }
    return memberRoles.get(userId)!;
  };

  // Most recent activity first, so a cap or the time budget only ever defers the quietest tickets.
  const lastActivity = (c: { id: string; last_message_id?: string | null }) => BigInt(c.last_message_id ?? c.id);
  const ordered = [...channels].sort((a, b) => {
    const x = lastActivity(a);
    const y = lastActivity(b);
    return x === y ? 0 : x > y ? -1 : 1;
  });
  const started = Date.now();
  for (const ch of ordered.slice(0, MAX_TICKETS_PER_RUN)) {
    if (Date.now() - started > SWEEP_TIME_BUDGET_MS) break;
    report.tickets++;
    await db
      .insert(supportTickets)
      .values({ serverId: server.id, channelId: ch.id, name: ch.name, openedAt: snowflakeDate(ch.id) })
      .onConflictDoNothing();
    let [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.channelId, ch.id));
    if (ticket.status === "resolved") {
      // A reopened channel: watch it again.
      [ticket] = await db.update(supportTickets).set({ status: "active", resolvedAt: null, aiPaused: false, pauseReason: null }).where(eq(supportTickets.id, ticket.id)).returning();
    }

    if (ch.last_message_id && ch.last_message_id !== ticket.lastMessageId) {
      const msgs = await channelMessages(ch.id, ticket.lastMessageId);
      ticket = await ingest(ticket, msgs, botId, server, rolesOf, report);
    }

    if (budget > 0 && (await needsAnswer(ticket))) {
      budget--;
      await answer(ticket, server, knowledge, report);
    }
  }
  return budget;
}

export async function ingest(
  ticket: Ticket,
  read: DiscordMessage[],
  botId: string,
  server: Server,
  rolesOf: (id: string) => Promise<string[]>,
  report: PollReport,
): Promise<Ticket> {
  if (!read.length) return ticket;
  // A unit delivery notice is not part of the conversation: it never names the
  // student, is never stored, and never reaches the AI. Reading still moves past it.
  const notices = await deliveryNoticeIds(db, read, botId);
  const msgs = notices.size ? read.filter((m) => !notices.has(m.id)) : read;
  let openerId = ticket.openerId;
  let openerName = ticket.openerName;
  if (!openerId) {
    // Ticket bots open with a message that mentions the student; otherwise the first person to write.
    // When the welcome message is out of reach, skip team members: the first
    // writer is often the team, not the student (that once made Aashir the
    // "student" of other people's tickets).
    const welcome = msgs.find((m) => m.author.bot && m.mentions.some((u) => !u.bot));
    let u = welcome?.mentions.find((x) => !x.bot);
    if (!u) {
      for (const m of msgs) {
        if (m.author.bot) continue;
        const roles = await rolesOf(m.author.id);
        if (!roles.some((r) => server.staffRoleIds.includes(r))) {
          u = m.author;
          break;
        }
      }
    }
    if (u) {
      openerId = u.id;
      openerName = displayName(u);
    }
  }

  let staffReplied = false;
  for (const m of msgs) {
    if (m.type !== 0 && m.type !== 19) continue; // normal messages and replies only
    let role: string;
    if (m.author.id === botId) role = "self";
    else if (m.author.bot) role = "bot";
    else {
      // Whoever opened the ticket is the student there, even if they are on the
      // team (so a team member can test the bot in their own ticket).
      if (openerId && m.author.id === openerId) role = "student";
      else {
        const roles = await rolesOf(m.author.id);
        const isStaff = roles.some((r) => server.staffRoleIds.includes(r)) || (!!openerId && m.author.id !== openerId);
        role = isStaff ? "staff" : "student";
      }
    }
    if (role === "staff") staffReplied = true;
    // Show @mentions as names, not raw Discord ids (which the redactor would blank out).
    const named = (s: string) => s.replace(/<@!?(\d+)>/g, (_, uid: string) => {
      const u = m.mentions.find((x) => x.id === uid);
      return u ? `@${displayName(u)}` : "@someone";
    });
    const text = [named(m.content), ...m.embeds.map((e) => [e.title, e.description].filter(Boolean).join(": "))].filter(Boolean).join("\n");
    const inserted = await db
      .insert(supportMessages)
      .values({
        ticketId: ticket.id,
        discordMessageId: m.id,
        authorId: m.author.id,
        authorName: displayName(m.author),
        role,
        content: redact(text).slice(0, 4000),
        attachments: m.attachments.map((a) => ({ name: a.filename, image: (a.content_type ?? "").startsWith("image/") })),
        sentAt: new Date(m.timestamp),
      })
      .onConflictDoNothing()
      .returning({ id: supportMessages.id });
    report.newMessages += inserted.length;
  }

  const last = msgs.at(-1);
  const patch: Partial<Ticket> = { lastMessageId: read[read.length - 1].id, ...(last ? { lastActivityAt: new Date(last.timestamp) } : {}), openerId, openerName };
  if (staffReplied) {
    Object.assign(patch, { humanJoined: true, aiPaused: true, pauseReason: "A team member replied" });
    await db.update(supportDrafts).set({ status: "superseded" }).where(and(eq(supportDrafts.ticketId, ticket.id), eq(supportDrafts.status, "pending")));
  }
  const [t] = await db.update(supportTickets).set(patch).where(eq(supportTickets.id, ticket.id)).returning();
  return t;
}

/** The newest message is from the student, settled, and nothing has been decided for it yet. */
async function needsAnswer(ticket: Ticket): Promise<boolean> {
  if (ticket.aiPaused || ticket.status !== "active") return false;
  const [last] = await db
    .select()
    .from(supportMessages)
    .where(and(eq(supportMessages.ticketId, ticket.id), inArray(supportMessages.role, ["student", "staff", "self"])))
    .orderBy(desc(supportMessages.sentAt))
    .limit(1);
  if (!last || last.role !== "student") return false;
  if (Date.now() - last.sentAt.getTime() < SETTLE_MS) return false;
  const [done] = await db.select({ id: supportDrafts.id }).from(supportDrafts).where(eq(supportDrafts.replyToMessageId, last.discordMessageId));
  return !done;
}

/** Reason on a student message the owner left unanswered before handing the ticket back. */
export const LEFT_BY_OWNER = "Left unanswered by you";

/**
 * Handing a ticket back to the bot only covers what the student says next. A
 * student message that was already waiting while the ticket was with Aashir
 * is one he chose to leave, so it is marked done and the bot stays quiet until
 * the student writes again.
 */
export async function skipWaitingMessages(ticketIds: string[]) {
  for (const ticketId of ticketIds) {
    const [last] = await db
      .select()
      .from(supportMessages)
      .where(and(eq(supportMessages.ticketId, ticketId), inArray(supportMessages.role, ["student", "staff", "self"])))
      .orderBy(desc(supportMessages.sentAt))
      .limit(1);
    if (!last || last.role !== "student") continue;
    await db
      .insert(supportDrafts)
      .values({ ticketId, replyToMessageId: last.discordMessageId, body: "", status: "superseded", reason: LEFT_BY_OWNER })
      .onConflictDoNothing();
  }
}

async function answer(ticket: Ticket, server: Server, knowledge: Awaited<ReturnType<typeof approvedKnowledge>>, report: PollReport) {
  const lines = await transcript(ticket.id);
  const [last] = await db
    .select()
    .from(supportMessages)
    .where(and(eq(supportMessages.ticketId, ticket.id), eq(supportMessages.role, "student")))
    .orderBy(desc(supportMessages.sentAt))
    .limit(1);
  if (!last) return;

  // Screenshots: fetched fresh for this one decision, never stored.
  let images: string[] = [];
  try {
    const recent = await channelMessages(ticket.channelId);
    const lastOurs = [...recent].reverse().find((m) => m.author.id !== ticket.openerId && !m.author.bot);
    images = recent
      .filter((m) => m.author.id === ticket.openerId && (!lastOurs || BigInt(m.id) > BigInt(lastOurs.id)))
      .flatMap((m) => m.attachments.filter((a) => (a.content_type ?? "").startsWith("image/") && a.size < 5_000_000).map((a) => a.url))
      .slice(-4);
  } catch {
    images = [];
  }

  // In a ticket a unit was sent to, a screenshot may show its sign-in details:
  // it never goes to the AI, and a person looks at it instead. Not knowing
  // counts as yes. While claims are closed on the server this asks nothing.
  const heldBack = env.UNIT_CLAIMS === "on" && images.length > 0 && (await unitSentInTicket(db, ticket.channelId).catch(() => true));
  if (heldBack) images = [];

  const d = await decide(knowledge, lines, images);
  if (!d) return;
  report.decisions++;

  const mustEscalate = heldBack || d.action === "escalate" || ALWAYS_HUMAN.has(d.category);
  const summary = d.summary || ticket.summary;
  if (d.action === "no_reply" && !mustEscalate) {
    await db.insert(supportDrafts).values({ ticketId: ticket.id, replyToMessageId: last.discordMessageId, body: "", status: "superseded", category: d.category, reason: "Nothing to answer" }).onConflictDoNothing();
    await db.update(supportTickets).set({ category: d.category, summary }).where(eq(supportTickets.id, ticket.id));
    return;
  }

  const unsafe = looksSensitive(d.reply);
  const canAuto = server.mode === "auto" && !mustEscalate && !unsafe && d.confidence !== "low" && !!d.reply;
  // In auto mode the student is never left in silence: when the bot cannot
  // answer (escalation, unsure, or a reply that touches a login), it says a
  // person is taking over and the ticket waits for the team.
  const handOff = server.mode === "auto" && !canAuto;
  const why = heldBack ? "Needs you: a screenshot that may show a unit's details" : mustEscalate ? `Needs you: ${CATEGORY_LABELS[d.category] ?? d.category}` : unsafe ? "Reply mentions a login or code" : d.confidence === "low" ? "Not sure of the answer" : null;
  const body = handOff ? HANDOFF_MESSAGE : d.reply;
  const [draft] = await db
    .insert(supportDrafts)
    .values({
      ticketId: ticket.id,
      replyToMessageId: last.discordMessageId,
      body,
      status: canAuto || handOff ? "sending" : "pending",
      escalate: mustEscalate || handOff,
      category: d.category,
      reason: why,
      auto: canAuto || handOff,
    })
    .onConflictDoNothing()
    .returning();
  if (!draft) return; // another run got here first

  const pause = mustEscalate || handOff;
  await db
    .update(supportTickets)
    .set({
      category: d.category,
      summary,
      ...(pause ? { status: "escalated", aiPaused: true, pauseReason: why ?? "Needs you" } : {}),
    })
    .where(eq(supportTickets.id, ticket.id));

  if (canAuto || handOff) {
    try {
      await deliver(draft.id, ticket, body, null);
      if (canAuto) report.sent++;
      if (canAuto && !ticket.firstReplyAt) {
        await alertTeam(`The bot is helping in ${ticket.name}${ticket.openerName ? ` (${ticket.openerName})` : ""}.\n${(summary || d.reply).slice(0, 300)}\n${ticketLink(server, ticket)}`, report);
      }
    } catch (err) {
      await db.update(supportDrafts).set({ status: "pending", auto: false, reason: "Could not send, try again" }).where(eq(supportDrafts.id, draft.id));
      report.errors.push(`send: ${(err as Error).message}`);
    }
    if (canAuto) return;
  }
  if (pause) report.escalated++;
  else report.drafts++;
  await alertTeam(
    `${pause ? "Needs you" : "Reply to approve"}: ${ticket.name}${ticket.openerName ? ` (${ticket.openerName})` : ""}${why ? `, ${why.replace(/^Needs you: /, "")}` : ""}.\n${(summary || d.reply).slice(0, 300)}\n${ticketLink(server, ticket)}`,
    report,
  );
  await sendPushToAdmins({
    title: pause ? `Ticket needs you: ${ticket.name}` : `Reply to approve: ${ticket.name}`,
    body: (summary || d.reply).slice(0, 140),
    url: "/admin/support",
  });
}

/** Post a reply in the ticket as the bot and record it. Used by auto mode and by the approve button. */
export async function deliver(draftId: string, ticket: Pick<Ticket, "id" | "channelId" | "firstReplyAt">, body: string, adminId: string | null) {
  const msg = await sendMessage(ticket.channelId, body);
  const now = new Date();
  await db.update(supportDrafts).set({ status: "sent", body, sentMessageId: msg.id, decidedBy: adminId, decidedAt: now }).where(eq(supportDrafts.id, draftId));
  await db
    .insert(supportMessages)
    .values({ ticketId: ticket.id, discordMessageId: msg.id, authorId: msg.author.id, authorName: displayName(msg.author), role: "self", content: redact(body), attachments: [], sentAt: new Date(msg.timestamp) })
    .onConflictDoNothing();
  await db
    .update(supportTickets)
    .set({ lastActivityAt: now, ...(ticket.firstReplyAt ? {} : { firstReplyAt: now }) })
    .where(eq(supportTickets.id, ticket.id));
}
