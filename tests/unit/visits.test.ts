import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, role: null as string | null, src: undefined as string | undefined }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => (h.role ? { user: { role: h.role } } : null) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "acc_src" && h.src ? { value: h.src } : undefined) }) }));
import { POST } from "@/app/api/visit/route";
import { funnel } from "@/lib/admin/funnel";
import { deviceOf, isBot, stepsOf } from "@/lib/visits";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const PC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const hit = (visit: unknown, path: unknown, headers: Record<string, string> = {}) =>
  POST(new Request("https://shop.test/api/visit", { method: "POST", headers: { "user-agent": PC, "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify({ visit, path }) }));
const rows = () => h.db.select().from(s.shopVisits);

beforeAll(async () => { h.db = drizzle(new PGlite(), { schema: s }) as unknown as Database; await migrate(h.db as never, { migrationsFolder: "drizzle" }); }, 120_000);
beforeEach(async () => { h.role = null; h.src = undefined; await h.db.delete(s.shopVisits); });

test("each page counts for the right steps, and private pages for none", () => {
  expect(stepsOf("/")).toEqual(["shop"]);
  expect(stepsOf("/bulk")).toEqual(["shop"]);
  expect(stepsOf("/accounts/some-tier")).toEqual(["shop", "product"]);
  expect(stepsOf("/checkout/some-tier")).toEqual(["shop", "checkout"]);
  for (const p of ["/checkout/success", "/checkout/pay", "/checkout/zelle", "/admin", "/admin/orders", "/login", "/portal", "/claim/x", "/affiliates/dashboard", "/dashboard", "/pay/abc"]) expect(stepsOf(p), p).toEqual([]);
});

test("robots and devices are told apart", () => {
  for (const ua of [null, "", "Googlebot/2.1", "Mozilla/5.0 HeadlessChrome/140", "WhatsApp/2.23", "curl/8", "facebookexternalhit/1.1", "Mozilla/5.0 Chrome-Lighthouse"]) expect(isBot(ua), String(ua)).toBe(true);
  // The apps most visitors open the shop in.
  const apps = [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.0.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US BytedanceWebview/d8a21c6",
    "Mozilla/5.0 (Linux; Android 14; SM-S918U Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 trill_370004 BytedanceWebview/d8a21c6",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 355.0.0.30.103 (iPhone16,2; iOS 18_1; en_US)",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]",
  ];
  for (const ua of apps) expect([isBot(ua), deviceOf(ua)], ua).toEqual([false, "phone"]);
  expect([isBot(PC), isBot(PHONE)]).toEqual([false, false]);
  expect([deviceOf(PC), deviceOf(PHONE), deviceOf(null)]).toEqual(["computer", "phone", "unknown"]);
});

test("reloading, or many requests at once, counts a visit once for each step", async () => {
  await Promise.all([hit(V1, "/"), hit(V1, "/"), hit(V1, "/accounts/t"), hit(V1, "/accounts/t"), hit(V1, "/checkout/t")]);
  await hit(V2, "/", { "user-agent": PHONE });
  const all = await rows();
  expect(all.filter((r) => r.visit === V1).map((r) => r.step).sort()).toEqual(["checkout", "product", "shop"]);
  expect(all.filter((r) => r.visit === V2)).toMatchObject([{ step: "shop", device: "phone", source: "unknown", tag: null }]);
});

test("only the kind of link is kept, never the address or the browser", async () => {
  h.src = `t.live-7k3mq9.${Math.floor(Date.now() / 1000)}~t.live-7k3mq9.${Math.floor(Date.now() / 1000)}`;
  await hit(V1, "/");
  const [row] = await rows();
  expect(row).toMatchObject({ source: "tag", tag: "live-7k3mq9", device: "computer" });
  expect(Object.keys(row).sort()).toEqual(["createdAt", "device", "source", "step", "tag", "visit"]);
});

test("admins, robots, other sites, opted out browsers and rubbish are not counted, and all get the same answer", async () => {
  const answers = [
    await hit(V1, "/", { "user-agent": "Googlebot/2.1" }),
    await hit(V1, "/", { "sec-gpc": "1" }),
    await hit(V1, "/", { "sec-fetch-site": "cross-site" }),
    await hit("someone@example.test", "/"),
    await hit(V1, "/admin"),
    await hit(V1, { a: 1 }),
    await POST(new Request("https://shop.test/api/visit", { method: "POST", headers: { "user-agent": PC }, body: "{not json" })),
  ];
  h.role = "admin";
  answers.push(await hit(V1, "/"));
  expect(answers.map((a) => a.status)).toEqual(Array(8).fill(204));
  expect(await rows()).toEqual([]);
  h.role = "customer";
  await hit(V1, "/");
  expect(await rows()).toHaveLength(1);
});

test("a database problem never reaches the visitor", async () => {
  const real = h.db;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  h.db = { select: () => { throw new Error("down"); } } as unknown as Database;
  expect((await hit(V1, "/")).status).toBe(204);
  h.db = real;
  log.mockRestore();
});

test("the figures follow the orders, leave out own and demo buyers, and keep unknown apart from zero", async () => {
  expect((await funnel(h.db, {})).countingSince).toBeNull();
  const now = new Date();
  const user = async (email: string, role: "customer" | "admin" = "customer") => (await h.db.insert(s.users).values({ email, role }).returning())[0].id;
  const [product] = await h.db.insert(s.products).values({ name: "Tier", slug: "tier", tierLabel: "100K", followerMin: 100_000, description: "x", retailPriceCents: 55_000 } as never).returning();
  const buyer = await user("buyer@example.test");
  const other = await user("other@example.test");
  let n = 0;
  const order = async (userId: string, o: Record<string, unknown>, ua?: string) => {
    const [made] = await h.db.insert(s.orders).values({ orderCode: `V${++n}`, userId, productId: product.id, unitPriceCents: 55_000, totalCents: 55_000, paymentMethod: "blitz", ...o } as never).returning();
    if (ua) await h.db.insert(s.auditLogs).values({ action: "order.created", entityType: "order", entityId: made.id, userAgent: ua });
  };
  await order(buyer, {}, PC); // card page never opened
  await order(buyer, { blitzOrderId: "b1" }, PC);
  await order(buyer, { blitzOrderId: "b2", paymentStatus: "paid", paidAt: now, deliveredAt: now }, PHONE);
  await order(other, { paymentMethod: "venmo", paymentStatus: "cancelled" }); // expired, device not known
  await order(other, { paymentMethod: "paypal", paymentStatus: "refunded", paidAt: now }, PHONE); // it was paid
  await order(await user("boss@example.test", "admin"), { paymentStatus: "paid", paidAt: now }, PC);
  await order(await user("demo.customer@example.com"), { paymentStatus: "paid", paidAt: now }, PC);
  await order(other, { createdAt: new Date(now.getTime() - 40 * 86_400_000), paymentStatus: "paid", paidAt: now }, PC); // another period
  await hit(V1, "/checkout/tier");
  await h.db.insert(s.bulkInquiries).values({ name: "Lead", email: "lead@example.test" });

  const f = await funnel(h.db, { from: new Date(now.getTime() - 86_400_000), to: new Date(now.getTime() + 60_000) });
  const by = Object.fromEntries(f.steps.map((x) => [x.step, x.count]));
  expect(by.shop.all).toBe(1);
  expect(by.product.all).toBe(0);
  expect(by.checkout.all).toBe(1);
  expect(by.submitted).toEqual({ all: 5, phone: 2, computer: 2, unknown: 1 });
  expect(by.payment_page.all).toBe(4);
  expect(by.paid).toMatchObject({ all: 2, phone: 2 });
  expect(by.delivered.all).toBe(1);
  expect(f).toMatchObject({ buyers: 2, inquiries: 1, sources: [{ source: "unknown", tag: null, visits: 1, checkouts: 1 }] });
  expect(f.countingSince).toBeInstanceOf(Date);
  expect(JSON.stringify(f)).not.toContain("@");
});
