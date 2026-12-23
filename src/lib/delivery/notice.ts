import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { unitDistributions } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { hashToken } from "@/lib/portal/sessions";
import { DiscordError, postMessage, type DiscordMessage } from "@/lib/support/discord";
import { deliveryOn } from "./config";
import type { Notice } from "./notice-text";

/** 32 random bytes, 43 characters. Only the SHA-256 is ever stored. */
export const newToken = () => randomBytes(32).toString("base64url");
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const isClaimToken = (v: unknown): v is string => typeof v === "string" && TOKEN.test(v);

export const claimUrl = (token: string) => `${env.APP_URL.replace(/\/$/, "")}/claim/${token}`;

/**
 * What became of a notice. "unknown" is a real answer: Discord may have posted
 * it although we never heard back, so it is neither sent nor failed until the
 * ticket has been read.
 */
export type SendResult = { result: "sent"; messageId: string } | { result: "refused"; error: string } | { result: "unknown"; error: string };

export interface NoticeSender {
  send(channelId: string, notice: Notice): Promise<SendResult>;
}

/** The only sender that reaches Discord. It checks the switch itself, whoever calls it. */
export function discordNoticeSender(db: Database): NoticeSender {
  return {
    async send(channelId, notice) {
      if (!(await deliveryOn(db, "claims"))) return { result: "refused", error: "Notices are switched off" };
      try {
        const m = await postMessage(channelId, notice as unknown as Record<string, unknown>);
        return { result: "sent", messageId: m.id };
      } catch (e) {
        if (e instanceof DiscordError) {
          const error = `Discord answered ${e.status}`;
          // A clear no, or "slow down" three times over. A server error may still have posted it.
          return e.status < 500 && e.status !== 408 ? { result: "refused", error } : { result: "unknown", error };
        }
        return { result: "unknown", error: "Discord did not answer" };
      }
    },
  };
}

/** Claim link tokens on a message's buttons, for our own messages only. */
export function noticeTokens(m: DiscordMessage, botId: string): string[] {
  if (m.author.id !== botId) return [];
  return (m.components ?? [])
    .flatMap((row) => row.components ?? [])
    .map((b) => /\/claim\/([A-Za-z0-9_-]{43})$/.exec(b.url ?? "")?.[1])
    .filter((t): t is string => Boolean(t));
}

/** A unit was sent to a student in this ticket, so a screenshot there may show sign-in details. */
export async function unitSentInTicket(db: Database, channelId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: unitDistributions.id })
    .from(unitDistributions)
    .where(and(eq(unitDistributions.channelId, channelId), or(isNotNull(unitDistributions.notifiedAt), isNotNull(unitDistributions.claimedAt), eq(unitDistributions.state, "notifying"))))
    .limit(1);
  return Boolean(row);
}

/**
 * For the support bot: which of these messages are delivery notices, by the
 * stored link and never by wording. The link is stored before the notice is
 * sent, so there is no moment when one could be read as an ordinary message.
 * Support replies carry no buttons, so without a notice this asks the database
 * nothing.
 */
export async function deliveryNoticeIds(db: Database, msgs: DiscordMessage[], botId: string): Promise<Set<string>> {
  const byHash = new Map<string, string>();
  for (const m of msgs) for (const t of noticeTokens(m, botId)) byHash.set(hashToken(t), m.id);
  if (!byHash.size) return new Set();
  const rows = await db.select({ hash: unitDistributions.noticeTokenHash }).from(unitDistributions).where(inArray(unitDistributions.noticeTokenHash, [...byHash.keys()]));
  return new Set(rows.map((r) => byHash.get(r.hash)!));
}
