import { createHmac } from "node:crypto";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, env: {} as { RESEND_WEBHOOK_SECRET?: string }, pushes: [] as unknown[] }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async (p: unknown) => { h.pushes.push(p); } }));
import { POST } from "@/app/api/webhooks/email/route";

const KEY = Buffer.from("made up signing key for a test").toString("base64");
let deliveryId = "";
const post = async (event: unknown, o: { ageS?: number; key?: string; tamper?: boolean; none?: boolean } = {}) => {
  const body = JSON.stringify(event);
  const at = String(Math.floor(Date.now() / 1000) - (o.ageS ?? 0));
  const sig = createHmac("sha256", Buffer.from(o.key ?? KEY, "base64")).update(`msg_1.${at}.${body}`).digest("base64");
  const headers: Record<string, string> = o.none ? {} : { "svix-id": "msg_1", "svix-timestamp": at, "svix-signature": `v1,AAAA v1,${sig}` };
  return (await POST(new Request("http://localhost/api/webhooks/email", { method: "POST", headers, body: o.tamper ? body.replace("prov-1", "prov-2") : body }))).status;
};
const event = (type: string, id = "prov-1") => ({ type, created_at: "2026-12-28T15:00:00.000Z", data: { email_id: id, to: ["buyer@example.test"], subject: "x" } });
const link = async () => (await h.db.select().from(s.accountDeliveryLinks))[0];

beforeAll(async () => {
  h.db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(h.db as never, { migrationsFolder: "drizzle" });
  const [u] = await h.db.insert(s.users).values({ email: "buyer@example.test" }).returning();
  const [p] = await h.db.insert(s.products).values({ slug: "p", name: "p", tierLabel: "T", followerMin: 0, retailPriceCents: 55000 } as never).returning();
  const [o] = await h.db.insert(s.orders).values({ orderCode: "ACC-E1", userId: u.id, productId: p.id, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "zelle", paymentStatus: "paid" } as never).returning();
  deliveryId = (await h.db.insert(s.accountDeliveries).values({ orderId: o.id, recipientEmail: "buyer@example.test", requestKey: "k", handoverAt: new Date(), state: "sent", sentAt: new Date() } as never).returning())[0].id;
}, 120_000);
beforeEach(async () => {
  h.env.RESEND_WEBHOOK_SECRET = `whsec_${KEY}`;
  h.pushes = [];
  await h.db.delete(s.accountDeliveryLinks);
  await h.db.insert(s.accountDeliveryLinks).values({ deliveryId, purpose: "first", tokenHash: "h", mail: {}, sendState: "sent", providerId: "prov-1", expiresAt: new Date(Date.now() + 1e8) } as never);
});

test("closed without a secret, and a wrong, old, changed or missing signature is refused and saves nothing", async () => {
  h.env.RESEND_WEBHOOK_SECRET = undefined;
  expect(await post(event("email.bounced"))).toBe(503);
  h.env.RESEND_WEBHOOK_SECRET = `whsec_${KEY}`;
  expect(await post(event("email.bounced"), { key: Buffer.from("some other signing key").toString("base64") })).toBe(401);
  expect(await post(event("email.bounced"), { ageS: 600 })).toBe(401);
  expect(await post(event("email.bounced"), { tamper: true })).toBe(401);
  expect(await post(event("email.bounced"), { none: true })).toBe(401);
  h.env.RESEND_WEBHOOK_SECRET = "whsec_";
  expect(await post(event("email.bounced"), { key: "" })).toBe(401);
  expect((await link()).arrival).toBeNull();
});

test("arrived, then bounced: the worse one stands in any order, twice changes nothing, and one alert names no buyer", async () => {
  const before = await link();
  expect(await post(event("email.delivered"))).toBe(200);
  expect(await link()).toMatchObject({ arrival: "arrived", arrivalAt: new Date("2026-12-28T15:00:00Z") });
  expect(await post(event("email.bounced"))).toBe(200);
  expect(await post(event("email.bounced"))).toBe(200);
  expect(await post(event("email.delivery_delayed"))).toBe(200);
  expect(await post(event("email.delivered"))).toBe(200);
  const after = await link();
  expect(after).toEqual({ ...before, arrival: "bounced", arrivalAt: after.arrivalAt });
  expect(h.pushes).toHaveLength(1);
  expect(JSON.stringify(h.pushes)).not.toMatch(/buyer@|ACC-E1/);
});

test("an email the service gave up on is shown as not arrived", async () => {
  expect(await post(event("email.suppressed"))).toBe(200);
  expect((await link()).arrival).toBe("bounced");
  expect(h.pushes).toHaveLength(1);
});

test("opens, clicks, unknown emails and odd content are taken and ignored", async () => {
  for (const e of [event("email.opened"), event("email.clicked"), event("email.bounced", "someone-else"), null, [], { type: "email.bounced" }, { type: "constructor", data: { email_id: "prov-1" } }]) expect(await post(e)).toBe(200);
  expect((await link()).arrival).toBeNull();
  expect(h.pushes).toHaveLength(0);
});
