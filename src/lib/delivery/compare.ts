import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { partnerTicketCategories, supportServers, ticketComparisonRuns, ticketConfirmations, ticketEvidence } from "@/lib/db/schema";
import { DiscordError, type DiscordChannel } from "@/lib/support/discord";
import { categoryHealth } from "@/lib/support/eligibility";
import { failure } from "@/lib/support/reading";
import type { TicketReader } from "./reader";
import { inspectTicket, openServer, resolveStudent, type ServerContext } from "./tickets";
import { cleanLabel } from "./text";

/**
 * Compares what was stored for every ticket with Discord now. It only reads
 * Discord and sends nothing. It writes its own tables, with one exception: a
 * confirmation whose ticket changed ends here, and an unopened send that
 * relied on it stops with it. One ticket that cannot be read is recorded on
 * its own row and the run goes on.
 */

/** Discord kept saying "slow down" this many tickets in a row: stop and leave the rest for the next run. */
const STOP_AFTER_LIMITED = 3;

export type ComparisonReport = {
  runId: string;
  counts: Record<"checked" | "new" | "same" | "changed" | "closed" | "hidden" | "moved" | "failed" | "left_for_next" | "confirmations_ended" | "categories_nearly_full" | "tickets_outside", number>;
  errors: string[];
};

export async function runComparison(
  db: Database,
  reader: TicketReader,
  opts: { trigger: "nightly" | "owner"; budgetMs?: number; now?: () => Date },
): Promise<ComparisonReport> {
  const now = opts.now ?? (() => new Date());
  const startedAt = now();
  const deadline = Date.now() + (opts.budgetMs ?? 45_000);
  const counts: ComparisonReport["counts"] = { checked: 0, new: 0, same: 0, changed: 0, closed: 0, hidden: 0, moved: 0, failed: 0, left_for_next: 0, confirmations_ended: 0, categories_nearly_full: 0, tickets_outside: 0 };
  const errors: string[] = [];
  const [run] = await db.insert(ticketComparisonRuns).values({ trigger: opts.trigger, startedAt }).returning({ id: ticketComparisonRuns.id });

  const assigned = await db.select().from(partnerTicketCategories);
  const servers = assigned.length ? await db.select().from(supportServers).where(inArray(supportServers.id, [...new Set(assigned.map((a) => a.serverId))])) : [];

  for (const server of servers) {
    const categories = assigned.filter((a) => a.serverId === server.id).map((a) => a.categoryId);
    let ctx: ServerContext;
    try {
      ctx = await openServer(db, reader, server, categories);
    } catch (e) {
      // Not one ticket is judged from a list that was not read.
      errors.push(failure(e));
      continue;
    }
    const health = categoryHealth(ctx.channels, categories, server.ticketPrefix);
    counts.categories_nearly_full += health.categories.filter((c) => c.level !== "ok").length;
    counts.tickets_outside += health.overflow.reduce((n, o) => n + o.tickets, 0);

    const stored = new Map((await db.select().from(ticketEvidence).where(eq(ticketEvidence.serverId, server.id))).map((r) => [r.channelId, r]));
    const open = new Set(ctx.tickets.map((t) => t.id));
    const missing = [...stored.values()].filter((r) => !open.has(r.channelId) && !r.closedAt);
    // The one waiting longest goes first, so whatever one run does not reach leads the next.
    const age = (id: string) => stored.get(id)?.checkedAt.getTime() ?? 0;
    const jobs = [
      ...ctx.tickets.map((channel) => ({ id: channel.id, name: channel.name, channel: channel as DiscordChannel | null })),
      ...missing.map((r) => ({ id: r.channelId, name: r.ticketName, channel: null })),
    ].sort((a, b) => age(a.id) - age(b.id));

    let limited = 0;
    for (const [k, job] of jobs.entries()) {
      if (Date.now() > deadline || limited >= STOP_AFTER_LIMITED) {
        counts.left_for_next += jobs.length - k;
        if (limited >= STOP_AFTER_LIMITED) errors.push("Discord asked us to slow down");
        break;
      }
      const at = now();
      const before = stored.get(job.id);
      try {
        if (job.channel) {
          const seen = await inspectTicket(ctx, job.channel);
          const hadOne = await hasConfirmation(db, job.id);
          await resolveStudent(db, ctx, seen, at);
          if (hadOne && !(await hasConfirmation(db, job.id))) counts.confirmations_ended++;
          const result = !before?.evidenceHash ? "new" : before.evidenceHash === seen.evidenceHash && before.state === seen.state ? "same" : "changed";
          await save(db, { channelId: job.id, serverId: server.id, ticketName: seen.name, state: seen.state, reason: seen.reason, studentId: seen.studentId, studentName: seen.studentName, evidenceHash: seen.evidenceHash, result, error: null, failures: 0, checkedAt: at, closedAt: null });
          counts[result]++;
        } else {
          const result = await whereIs(reader, job.id);
          // The stored evidence stays as it was: a hidden ticket is not a closed one, and may come back.
          await db.update(ticketEvidence).set({ result, error: null, failures: 0, checkedAt: at, closedAt: result === "closed" ? at : null }).where(eq(ticketEvidence.channelId, job.id));
          counts[result]++;
        }
        counts.checked++;
        limited = 0;
      } catch (e) {
        counts.failed++;
        limited = e instanceof DiscordError && e.status === 429 ? limited + 1 : 0;
        const failed = { result: "failed", error: failure(e), failures: (before?.failures ?? 0) + 1, checkedAt: at };
        try {
          await db
            .insert(ticketEvidence)
            .values({ channelId: job.id, serverId: server.id, ticketName: cleanLabel(job.name, 100), ...failed })
            .onConflictDoUpdate({ target: ticketEvidence.channelId, set: failed });
        } catch (err) {
          errors.push(failure(err));
        }
      }
    }
  }
  await db.update(ticketComparisonRuns).set({ finishedAt: now(), counts, errors }).where(eq(ticketComparisonRuns.id, run.id));
  return { runId: run.id, counts, errors };
}

/** A ticket that is not in the list: gone for good, hidden from the bot (as after a private claim), or moved elsewhere. */
export async function whereIs(reader: TicketReader, channelId: string): Promise<"closed" | "hidden" | "moved"> {
  try {
    await reader.channel(channelId);
    return "moved";
  } catch (e) {
    if (e instanceof DiscordError && e.status === 404) return "closed";
    if (e instanceof DiscordError && e.status === 403) return "hidden";
    throw e;
  }
}

async function save(db: Database, row: typeof ticketEvidence.$inferInsert) {
  const { channelId, ...set } = row;
  await db.insert(ticketEvidence).values({ channelId, ...set }).onConflictDoUpdate({ target: ticketEvidence.channelId, set });
}

async function hasConfirmation(db: Database, channelId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: ticketConfirmations.id })
    .from(ticketConfirmations)
    .where(and(eq(ticketConfirmations.channelId, channelId), isNull(ticketConfirmations.endedAt)));
  return Boolean(row);
}
