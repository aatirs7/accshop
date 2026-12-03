"use server";

import { gte, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { assistantLog, orders } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth-helpers";
import { env } from "@/lib/env";
import { askCrm, LOOKUP_LABELS } from "@/lib/ai/ask";

/** Where each order code in an answer leads. */
export type AnswerLinks = Record<string, { href: string; reply: boolean }>;

async function answerLinks(answer: string): Promise<AnswerLinks> {
  const codes = [...new Set([...answer.matchAll(/\bACC-[A-Z0-9]{4,10}\b/g)].map((m) => m[0]))].slice(0, 40);
  if (!codes.length) return {};
  const rows = await db.select({ code: orders.orderCode }).from(orders).where(inArray(orders.orderCode, codes));
  return Object.fromEntries(rows.map((r) => [r.code, { href: `/admin/orders/${r.code}`, reply: false }]));
}

/** Ask AI: admin only, capped per day, every question and answer logged. */
export async function askTheCrm(
  question: string,
  history: { q: string; a: string }[] = [],
): Promise<{ ok: boolean; answer: string; lookups: string[]; links?: AnswerLinks }> {
  const admin = await requireAdmin();
  const q = String(question ?? "").trim();
  if (q.length < 3) return { ok: false, answer: "Type a question first.", lookups: [] };
  const [asked] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(assistantLog)
    .where(gte(assistantLog.createdAt, new Date(Date.now() - 86_400_000)));
  if ((asked?.n ?? 0) >= env.ASSISTANT_DAILY_LIMIT) {
    return { ok: false, answer: "Ask AI has answered its daily limit of questions. It will be back within 24 hours.", lookups: [] };
  }
  const res = await askCrm(
    q,
    Array.isArray(history) ? history.slice(-6).map((h) => ({ q: String(h?.q ?? ""), a: String(h?.a ?? "") })) : [],
  );
  await db.insert(assistantLog).values({ userId: admin.id, question: q.slice(0, 1000), answer: res.answer.slice(0, 4000), ok: res.ok, lookups: res.lookups });
  const links = res.ok ? await answerLinks(res.answer).catch(() => ({})) : {};
  return { ok: res.ok, answer: res.answer, lookups: [...new Set(res.lookups.map((l) => LOOKUP_LABELS[l] ?? l))], links };
}

/** Whether Ask AI can answer (a key is set). */
export async function askAvailable(): Promise<boolean> {
  return !!env.ANTHROPIC_API_KEY;
}

