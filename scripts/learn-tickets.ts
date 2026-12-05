/**
 * One-off learning pass: read the open ticket channels (read only, never posts),
 * store the redacted transcripts, and suggest one knowledge entry per ticket.
 * Suggestions land as "pending" for the owner to approve. Server mode is not touched.
 * Run: npx tsx --env-file=.env.local scripts/learn-tickets.ts
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { supportKnowledge, supportServers, supportTickets } from "@/lib/db/schema";
import { suggestLesson } from "@/lib/support/ai";
import { botUser, channelMessages, guildChannels, guildMember } from "@/lib/support/discord";
import { ingest, snowflakeDate, transcript, type PollReport } from "@/lib/support/poll";
import { redact } from "@/lib/support/redact";

async function main() {
  const me = await botUser();
  const servers = await db.select().from(supportServers);
  const report: PollReport = { servers: 0, tickets: 0, newMessages: 0, decisions: 0, sent: 0, drafts: 0, escalated: 0, closed: 0, lessons: 0, errors: [] };
  let skipped = 0;

  for (const server of servers) {
    if (!server.ticketCategoryIds.length) continue;
    report.servers++;
    console.log(`${server.name}: mode ${server.mode} (left unchanged)`);
    const channels = (await guildChannels(server.guildId)).filter(
      (c) => c.type === 0 && c.parent_id && server.ticketCategoryIds.includes(c.parent_id) && (!server.ticketPrefix || c.name.startsWith(server.ticketPrefix)),
    );
    const roleCache = new Map<string, string[]>();
    const rolesOf = async (id: string) => {
      if (!roleCache.has(id)) roleCache.set(id, await guildMember(server.guildId, id).then((m) => m.roles).catch(() => []));
      return roleCache.get(id)!;
    };

    for (const ch of channels) {
      report.tickets++;
      await db.insert(supportTickets).values({ serverId: server.id, channelId: ch.id, name: ch.name, openedAt: snowflakeDate(ch.id) }).onConflictDoNothing();
      let [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.channelId, ch.id));
      if (ch.last_message_id && ch.last_message_id !== ticket.lastMessageId) {
        ticket = await ingest(ticket, await channelMessages(ch.id, ticket.lastMessageId), me.id, server, rolesOf, report);
      }
      if (ticket.learned) continue;
      const lines = await transcript(ticket.id);
      if (lines.filter((l) => l.role === "student").length < 2 || !lines.some((l) => l.role === "staff")) {
        skipped++;
        continue;
      }
      try {
        const lesson = await suggestLesson(lines);
        await db.update(supportTickets).set({ learned: true }).where(eq(supportTickets.id, ticket.id));
        if (lesson) {
          await db.insert(supportKnowledge).values({ kind: "example", title: lesson.title, body: redact(lesson.body), status: "pending", source: "ticket", sourceTicketId: ticket.id });
          report.lessons++;
        }
        process.stdout.write(lesson ? "+" : ".");
      } catch (err) {
        report.errors.push(`${ch.name}: ${(err as Error).message}`.slice(0, 200));
      }
    }
  }
  console.log(`\ntickets ${report.tickets}, messages stored ${report.newMessages}, too thin to learn from ${skipped}, suggestions ${report.lessons}, errors ${report.errors.length}`);
  for (const e of report.errors) console.log("  " + e);
  process.exit(0);
}

main().catch((e) => {
  console.error(String((e as Error)?.message ?? e));
  process.exit(1);
});
