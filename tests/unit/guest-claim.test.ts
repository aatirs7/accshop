import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, pushes: [] as { title: string; body: string }[], fail: false, user: null as null | { id: string; email: string } }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth-helpers", () => ({ requireUser: async () => h.user }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: async () => false, emailConfigured: () => false }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async (p: { title: string; body: string }) => { if (h.fail) throw new Error("down"); h.pushes.push(p); } }));
import { submitOrderClaim, submitWarrantyClaim } from "@/actions/claims";
import { checkReferral } from "@/actions/check-promo";
import { matchFaq } from "@/lib/faq";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
let productId = "", buyer = "";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const claim = (o: Record<string, string> = {}) => submitOrderClaim(null, form({ orderCode: "GA1", email: "Buyer@Example.test", reason: "It was banned on day three.", ...o }));
const rows = () => h.db.select().from(s.warrantyClaims);
async function order(code: string, units: { at: Date | null; replaces?: number }[], o: Record<string, unknown> = {}) {
  const [made] = await h.db.insert(s.orders).values({ orderCode: code, userId: buyer, productId, unitPriceCents: 55_000, totalCents: 55_000, paymentMethod: "blitz", paymentStatus: "paid", ...o } as never).returning();
  const ids: string[] = [];
  for (const u of units) ids.push((await h.db.insert(s.deliverables).values({ orderId: made.id, status: u.at ? "delivered" : "pending", deliveredAt: u.at, createdAt: new Date(1_700_000_000_000 + ids.length), replacesDeliverableId: u.replaces === undefined ? null : ids[u.replaces] }).returning())[0].id);
  return ids;
}
beforeAll(async () => {
  h.db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(h.db as never, { migrationsFolder: "drizzle" });
  productId = (await h.db.insert(s.products).values({ name: "Tier", slug: "tier", tierLabel: "100K", followerMin: 100_000, description: "x", retailPriceCents: 55_000 } as never).returning())[0].id;
  buyer = (await h.db.insert(s.users).values({ email: "buyer@example.test" }).returning())[0].id;
}, 120_000);
beforeEach(async () => { h.pushes = []; h.fail = false; h.user = null; await h.db.delete(s.warrantyClaims); await h.db.delete(s.orders); });

test("order code and email file a claim, and the phone alert repeats nothing about the buyer", async () => {
  const [unit] = await order("GA1", [{ at: ago(3) }]);
  expect(await claim({ orderCode: " ga1 " })).toEqual({ ok: true });
  expect(await rows()).toMatchObject([{ deliverableId: unit, userId: buyer, status: "open", reason: "It was banned on day three." }]);
  expect(h.pushes).toHaveLength(1);
  expect(JSON.stringify(h.pushes)).not.toMatch(/buyer|example|banned/i);
});

test("a wrong code, a wrong email and an unpaid order all get the same answer", async () => {
  await order("GA1", [{ at: ago(3) }]);
  await order("GA2", [{ at: ago(3) }], { paymentStatus: "pending" });
  const answers = [await claim({ orderCode: "NOPE1" }), await claim({ email: "other@example.test" }), await claim({ orderCode: "GA2" })];
  expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  expect(answers[0].ok).toBe(false);
  expect(await rows()).toHaveLength(0);
  expect(h.pushes).toHaveLength(0);
});

test("sending it several times at once makes one claim and one alert", async () => {
  await order("GA1", [{ at: ago(3) }]);
  const all = await Promise.all([claim(), claim(), claim()]);
  expect(all.filter((a) => a.ok)).toHaveLength(1);
  expect(await rows()).toHaveLength(1);
  expect(h.pushes).toHaveLength(1);
  await h.db.update(s.warrantyClaims).set({ status: "in_review" });
  expect(await claim()).toMatchObject({ ok: false, error: expect.stringContaining("already an open claim") });
});

test("the 14 days are the same as for a signed in claim", async () => {
  await order("GA1", [{ at: ago(15) }]);
  await order("GA2", [{ at: null }]);
  expect(await claim()).toMatchObject({ error: expect.stringContaining("expired") });
  expect(await claim({ orderCode: "GA2" })).toMatchObject({ error: expect.stringContaining("once the account is delivered") });
  expect(await rows()).toHaveLength(0);
});

test("a replacement is claimed itself, and an order with several accounts asks which one", async () => {
  const ids = await order("GA1", [{ at: ago(6) }, { at: ago(2), replaces: 0 }]);
  expect(await claim()).toEqual({ ok: true });
  expect((await rows())[0].deliverableId).toBe(ids[1]);
  await order("GA4", [{ at: ago(6) }, { at: null, replaces: 0 }]);
  expect(await claim({ orderCode: "GA4" })).toMatchObject({ ok: false, error: expect.stringContaining("already being prepared") });
  const many = await order("GA3", [{ at: ago(9) }, { at: ago(20) }, { at: ago(2), replaces: 0 }, { at: null }, { at: ago(3) }]);
  const asked = await claim({ orderCode: "GA3" });
  expect(asked).toMatchObject({ ok: false, error: expect.stringContaining("Pick the one"), accounts: [{ number: 2 }, { number: 3 }, { number: 5 }] });
  // Nothing about the order leaves before the email matches.
  expect(await claim({ orderCode: "GA3", email: "other@example.test" })).not.toHaveProperty("accounts");
  // The replaced one and the one not delivered yet cannot be picked, and the days are each account's own.
  for (const account of ["1", "4", "9"]) expect(await claim({ orderCode: "GA3", account })).toHaveProperty("accounts");
  expect(await claim({ orderCode: "GA3", account: "2" })).toMatchObject({ ok: false, error: expect.stringContaining("expired") });
  expect(await rows()).toHaveLength(1);
  expect(await claim({ orderCode: "GA3", account: "5" })).toEqual({ ok: true });
  expect(await claim({ orderCode: "GA3", account: "3" })).toEqual({ ok: true });
  expect(await claim({ orderCode: "GA3", account: "5" })).toMatchObject({ error: expect.stringContaining("already an open claim") });
  expect((await rows()).map((r) => r.deliverableId).slice(1).sort()).toEqual([many[4], many[2]].sort());
});

test("a replacement keeps the first account's 14 days on an order made since that rule began", async () => {
  const { PER_ACCOUNT_WARRANTY_FROM } = await import("@/lib/inventory/slots");
  const created = new Date(PER_ACCOUNT_WARRANTY_FROM.getTime() + DAY);
  vi.useFakeTimers({ now: created.getTime() + 16 * DAY, toFake: ["Date"] });
  try {
    await order("GA8", [{ at: new Date(created.getTime() + DAY) }, { at: ago(2), replaces: 0 }, { at: ago(2) }], { createdAt: created });
    expect(await claim({ orderCode: "GA8", account: "2" })).toMatchObject({ ok: false, error: expect.stringContaining("expired") });
    expect(await claim({ orderCode: "GA8", account: "3" })).toEqual({ ok: true });
  } finally {
    vi.useRealTimers();
  }
});

test("a bot saves nothing, a short reason is explained, and a failed alert does not lose the claim", async () => {
  await order("GA1", [{ at: ago(1) }]);
  expect(await claim({ website: "x" })).toEqual({ ok: true });
  expect(await rows()).toHaveLength(0);
  expect(await claim({ reason: "bad" })).toMatchObject({ error: expect.stringContaining("10 characters") });
  h.fail = true;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await claim()).toEqual({ ok: true });
  log.mockRestore();
  expect(await rows()).toHaveLength(1);
});

test("a signed in claim still works, for the buyer's own account only, and now alerts too", async () => {
  const [unit] = await order("GA1", [{ at: ago(1) }]);
  const send = () => submitWarrantyClaim(null, form({ deliverableId: unit, reason: "It was banned on day three." }));
  h.user = { id: "someone-else", email: "x@example.test" };
  expect(await send()).toMatchObject({ ok: false });
  h.user = { id: buyer, email: "buyer@example.test" };
  expect(await send()).toEqual({ ok: true });
  expect(h.pushes).toHaveLength(1);
});

test("a referral code is known only while its owner is active", async () => {
  const id = (await h.db.insert(s.users).values({ email: "aff@example.test" }).returning())[0].id;
  await h.db.insert(s.affiliates).values({ userId: id, code: "GOODCODE", displayName: "A" } as never);
  expect([await checkReferral("goodcode"), await checkReferral("GOODCOED"), await checkReferral("")]).toEqual([true, false, false]);
  await h.db.update(s.affiliates).set({ status: "suspended" } as never);
  expect(await checkReferral("GOODCODE")).toBe(false);
});

test("the help chat answers what was asked", () => {
  const says = (q: string) => matchFaq(q)?.question ?? null;
  expect(says("Can I get my money back")).toBe("Can I get my money back?");
  expect(says("refund?")).toBe("Can I get my money back?");
  expect(says("Where is my order")).toBe("Where is my order?");
  expect(says("I haven\u2019t received my account")).toBe("Where is my order?");
  expect(says("I can't log in")).toBe("I can't log in");
  expect(says("i cant login to the account")).toBe("I can't log in");
  expect(says("how do i make money referring")).toBe("Can I earn by referring people?");
  expect(says("how long does delivery take")).toBe("How fast is delivery?");
  expect(says("can I pay with cash app")).toBe("What payment methods do you accept?");
  expect(says("my account got banned")).toBe("What does the warranty cover?");
  expect(says("wholesale price for 10")).toBe("Do you offer bulk or partner pricing?");
  expect(says("talk to a human")).toBe("How do I contact support?");
  expect(says("do you take cards")).toBe("What payment methods do you accept?");
  expect(says("are accounts guaranteed")).toBe("What does the warranty cover?");
  expect(says("which bank do you use")).toBeNull();
});
