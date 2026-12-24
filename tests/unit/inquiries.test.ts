import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, pushes: [] as { title: string; body: string }[], fail: false }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async (p: { title: string; body: string }) => { if (h.fail) throw new Error("push down"); h.pushes.push(p); } }));
import { submitBulkInquiry } from "@/actions/inquiries";
import { FAQS } from "@/lib/faq";

let db: Database;
const send = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries({ name: "Sam Sample", email: "Sam@Example.test", quantityInterest: "5 now", ...o })) f.set(k, v); return submitBulkInquiry(null, f); };
const rows = () => db.select().from(s.bulkInquiries);
beforeAll(async () => { h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database; await migrate(db as never, { migrationsFolder: "drizzle" }); }, 120_000);
beforeEach(async () => { h.pushes = []; h.fail = false; await db.delete(s.bulkInquiries); });

test("a lead is saved with its timing and contact, and the phone alert names nobody", async () => {
  expect(await send({ company: "Sample Coaching", timing: "this month", contactBy: "text me", message: "Hello" })).toEqual({ ok: true });
  expect(await rows()).toMatchObject([{ email: "sam@example.test", company: "Sample Coaching", quantityInterest: "5 now", status: "new", message: "Timing: this month\nBest contact: text me\nHello" }]);
  expect(h.pushes).toHaveLength(1);
  expect(JSON.stringify(h.pushes)).not.toMatch(/sam|sample|text me/i);
});

test("sending it twice, even at once, keeps one lead and one alert", async () => {
  await Promise.all([send({}), send({}), send({ email: "sam@example.test" })]);
  expect(await rows()).toHaveLength(1);
  expect(h.pushes).toHaveLength(1);
});

test("new details are added to the open lead, and a finished or old one starts again", async () => {
  await send({ message: "First" });
  await send({ quantityInterest: "20 a month", message: "Second" });
  const [r] = await rows();
  expect(await rows()).toHaveLength(1);
  expect(r.quantityInterest).toBe("5 now");
  expect(r.message).toMatch(/First[\s\S]*20 a month[\s\S]*Second/);
  await db.update(s.bulkInquiries).set({ status: "closed" as never });
  await send({ message: "Third" });
  expect(await rows()).toHaveLength(2);
  await db.update(s.bulkInquiries).set({ status: "new", createdAt: new Date(Date.now() - 40 * 86_400_000) });
  await send({ message: "Fourth" });
  expect(await rows()).toHaveLength(3);
});

test("a bot, a bad address and a failed alert", async () => {
  expect(await send({ website: "x" })).toEqual({ ok: true });
  expect((await send({ email: "nope" })).ok).toBe(false);
  expect(await rows()).toEqual([]);
  h.fail = true;
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await send({})).toEqual({ ok: true });
  expect(await rows()).toHaveLength(1);
  quiet.mockRestore();
});

test("the shop makes no claim there is no record for", () => {
  const dir = "src/components/marketing";
  const all = JSON.stringify(FAQS.map((f) => [f.question, f.answer])) + ["src/app/(marketing)/page.tsx", "src/app/(marketing)/bulk/page.tsx", "src/app/(marketing)/contact/page.tsx", "src/app/(marketing)/accounts/page.tsx", "src/app/(marketing)/accounts/[slug]/page.tsx", ...readdirSync(dir).map((f) => `${dir}/${f}`)].map((f) => readFileSync(f, "utf8")).join("\n");
  // "Within 24 hours" is the owner's delivery promise since 2026-12-24. It is
  // allowed only as his setting (src/lib/delivery-window.ts), never typed into a page.
  expect(all).not.toMatch(/(deliver|payment|receive)[^.\n]{0,40}(within |in )?24 hours|24 hours of payment/i);
  expect(all).not.toMatch(/organic|low ban risk|no questions|loved by|\+ buyers|risk-free|24\/7|restocked weekly|compareAt.*line-through|aashirsiddiqui13/i);
});
