/**
 * One-off: load Aashir's ACCSHOPP_AI_SUPPORT_KNOWLEDGE_BASE.md (Dec 2026) as
 * approved bot knowledge, one entry per section, and archive the older pending
 * suggestions it replaces. Run: npx tsx --env-file=.env.local scripts/import-aashir-kb.ts <file> [--apply]
 */
import { readFileSync } from "node:fs";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { supportKnowledge } from "@/lib/db/schema";
import { looksSensitive, mentionsWarrantyTerms } from "@/lib/support/redact";

const KIND: Record<string, string> = { "1": "instruction", "2": "instruction", "3": "instruction", "4": "guide", "5": "guide", "6": "faq", "7": "guide", "8": "instruction", "9": "example" };

async function main() {
  const [file, flag] = process.argv.slice(2);
  const md = readFileSync(file, "utf8");
  const parts = md.split(/^## /m).slice(1);
  const entries = [];
  for (const p of parts) {
    const nl = p.indexOf("\n");
    const head = p.slice(0, nl).trim();
    const num = head.match(/^(\d+)\./)?.[1];
    if (!num || !KIND[num]) continue; // section 10 is the developer checklist
    // Links are provenance for us, not something the bot should send students.
    const body = p.slice(nl + 1).replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1").replace(/—/g, ",").replace(/credential-change/g, "credential change").trim();
    const title = head.replace(/^\d+\.\s*/, "").replace(/—/g, "-").slice(0, 120);
    const flags = [looksSensitive(body) && "sensitive", mentionsWarrantyTerms(`${title}\n${body}`) && "warranty", body.length > 8000 && "too long"].filter(Boolean);
    console.log(`${num} [${KIND[num]}] ${title} (${body.length} chars) ${flags.join(",") || "ok"}`);
    entries.push({ kind: KIND[num], title, body, flags });
  }
  if (flag !== "--apply") return;
  if (entries.some((e) => e.flags.length)) throw new Error("Flagged sections, not applying");
  const old = await db.select({ id: supportKnowledge.id }).from(supportKnowledge).where(eq(supportKnowledge.status, "pending"));
  await db.insert(supportKnowledge).values(entries.map((e) => ({ kind: e.kind, title: e.title, body: e.body, status: "approved", source: "import" })));
  if (old.length)
    await db.update(supportKnowledge).set({ status: "archived", updatedAt: new Date() }).where(and(eq(supportKnowledge.status, "pending"), inArray(supportKnowledge.id, old.map((o) => o.id))));
  console.log(`Imported ${entries.length}, archived ${old.length} older pending suggestions.`);
}
main().then(() => process.exit(0), (e) => { console.error(String(e?.message ?? e).slice(0, 200)); process.exit(1); });
