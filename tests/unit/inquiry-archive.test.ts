import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, admin: true }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth-helpers", () => { const ok = async () => { if (!h.admin) throw new Error("FORBIDDEN"); return { id: "ia-admin" }; }; return { requireAdmin: ok, requireAdminPage: ok }; });
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => {}, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/" }));

import { restoreInquiry } from "@/actions/admin/partners";
import { submitBulkInquiry } from "@/actions/inquiries";
import InquiriesPage from "@/app/admin/inquiries/page";
import { dashboardData } from "@/lib/admin/dashboard";
import { funnel } from "@/lib/admin/funnel";
import { archiveReviewed, fingerprint, restoreInquiries } from "@/lib/inquiries/archive";

let db: Database;
let reviewed: { id: string; sha256: string }[];
const all = () => db.select().from(s.bulkInquiries).orderBy(s.bulkInquiries.id);
const run = (apply: boolean, list = reviewed) => archiveReviewed(db, { reviewed: list, note: "Test data", apply });
const logs = (action: string) => db.select().from(s.auditLogs).where(eq(s.auditLogs.action, action));
const page = async (view?: string) => renderToStaticMarkup(await InquiriesPage({ searchParams: Promise.resolve({ view }) }));
const waiting = async () => (await dashboardData(db)).queue.find((q) => q.key === "apps")?.count ?? 0;

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  await db.insert(s.users).values({ id: "ia-admin", email: "ia-admin@example.test", role: "admin" });
}, 120_000);
beforeEach(async () => {
  h.admin = true;
  await db.delete(s.orders);
  await db.delete(s.auditLogs);
  await db.delete(s.bulkInquiries);
  const rows = await db.insert(s.bulkInquiries).values(Array.from({ length: 22 }, (_, i) => ({ name: `Junk ${i}`, email: `junk-${i}@example.test`, company: "qwzx", quantityInterest: "zzz", message: "xkcq", createdAt: new Date(Date.UTC(2026, 7, 14 + i)) }))).returning();
  reviewed = rows.map((r) => ({ id: r.id, sha256: fingerprint(r) }));
  await db.insert(s.bulkInquiries).values({ name: "Real Lead", email: "real@example.test", quantityInterest: "10 now" });
});

test("a dry run changes nothing; the real run archives the 22, keeps a full copy and leaves the 23rd alone", async () => {
  const before = await all();
  expect(await run(false)).toMatchObject({ ok: true, archived: 0 });
  expect(await all()).toEqual(before);
  expect(await logs("inquiry.archived")).toEqual([]);

  expect(await run(true)).toMatchObject({ ok: true, archived: 22 });
  const after = await all();
  expect(after).toHaveLength(23);
  expect(after.filter((r) => !r.archivedAt).map((r) => r.name)).toEqual(["Real Lead"]);
  const copies = await logs("inquiry.archived");
  expect(copies).toHaveLength(22);
  const one = before.find((r) => r.id === copies[0].entityId)!;
  expect(copies[0].metadata).toMatchObject({ note: "Test data", snapshot: { ...one, createdAt: one.createdAt.toISOString() } });

  expect(await run(true)).toMatchObject({ ok: true, archived: 0, already: 22 });
  expect(await logs("inquiry.archived")).toHaveLength(22);
});

test("one inquiry that changed, was answered, is missing or belongs to a buyer stops the whole set", async () => {
  const id = reviewed[3].id;
  const refused = async (why: RegExp, list = reviewed) => {
    const r = await run(true, list);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.problems.join()).toMatch(why);
    expect((await all()).filter((q) => q.archivedAt)).toEqual([]);
  };
  await db.update(s.bulkInquiries).set({ status: "contacted" }).where(eq(s.bulkInquiries.id, id));
  await refused(/status is contacted/);
  await db.update(s.bulkInquiries).set({ status: "new", message: "Actually I want 10" }).where(eq(s.bulkInquiries.id, id));
  await refused(/changed since/);
  await db.update(s.bulkInquiries).set({ message: "xkcq" }).where(eq(s.bulkInquiries.id, id));
  await refused(/not found/, [...reviewed, { id: "nope", sha256: "x" }]);
  await refused(/repeats/, [...reviewed, reviewed[0]]);
  const [u] = await db.insert(s.users).values({ email: "junk-3@example.test" }).returning();
  const [p] = await db.insert(s.products).values({ slug: "ia-p", name: "Sample", tierLabel: "S", followerMin: 0, retailPriceCents: 55000 } as never).returning();
  await db.insert(s.orders).values({ orderCode: "ACC-IA", userId: u.id, productId: p.id, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "paypal" });
  await refused(/has an order/);
});

test("archived ones leave the list, the counts and the funnel, and come back whole", async () => {
  expect([await waiting(), (await funnel(db, {})).inquiries]).toEqual([23, 23]);
  const before = await all();
  await run(true);
  expect([await waiting(), (await funnel(db, {})).inquiries]).toEqual([1, 1]);
  expect(await page()).toMatch(/Real Lead[\s\S]*/);
  expect(await page()).not.toContain("Junk 1");
  expect(await page()).toContain("22 archived");
  expect(await page("archived")).toContain("Junk 1");
  expect(await page("archived")).not.toContain("Real Lead");

  // Writing again from an archived address is a new lead, not lost in the archive.
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: "Now Real", email: "junk-21@example.test", quantityInterest: "5" })) f.set(k, v);
  expect(await submitBulkInquiry(null, f)).toEqual({ ok: true });
  expect(await waiting()).toBe(2);
  await db.delete(s.bulkInquiries).where(eq(s.bulkInquiries.name, "Now Real"));

  expect(await restoreInquiry(reviewed[0].id)).toEqual({ ok: true });
  expect(await restoreInquiry(reviewed[0].id)).toMatchObject({ ok: false });
  expect(await restoreInquiries(db, reviewed.map((r) => r.id), null)).toBe(21);
  expect(await all()).toEqual(before);
  expect(await logs("inquiry.restored")).toHaveLength(22);
  h.admin = false;
  await expect(restoreInquiry(reviewed[1].id)).rejects.toThrow("FORBIDDEN");
});

test("the committed list is 22 ids and hashes, with nobody's details in it", () => {
  const list = JSON.parse(readFileSync("scripts/archive-test-inquiries.json", "utf8")) as Record<string, string>[];
  expect(list).toHaveLength(22);
  for (const r of list) expect(r).toEqual({ id: expect.stringMatching(/^01[0-9A-HJKMNP-TV-Z]{24}$/), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
});
