import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The two switches, one closed at a time. The email service is a stand-in and must never be asked.
const h = vi.hoisted(() => ({ db: null as unknown as Database, session: null as unknown, send: vi.fn(), server: false }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendTracked: h.send, emailConfigured: (k: string) => h.server && k === "account_delivery" }));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { deliverAccounts, retryDelivery, sendDeliveryAgain, sendNewLink, switchAccountDelivery } from "@/actions/admin/account-delivery";
import { POST } from "@/app/api/account-access/route";
import { deliveryEmailsOn } from "@/lib/account-delivery/config";

beforeAll(async () => {
  const db = drizzle(new PGlite(), { schema: s });
  await migrate(db, { migrationsFolder: "drizzle" });
  h.db = db as unknown as Database;
  const [admin] = await h.db.insert(s.users).values({ email: "admin@example.test", role: "admin" }).returning();
  h.session = { user: { id: admin.id, role: "admin" } };
}, 120_000);
beforeEach(async () => {
  h.send.mockReset();
  h.server = false;
  await h.db.delete(s.accountDeliverySettings);
});

const ask = (origin = "http://localhost:3000") => POST(new Request("http://localhost:3000/api/account-access", { method: "POST", headers: { origin, host: "localhost:3000" }, body: JSON.stringify({ step: "view", token: "x" }) }));
const closed = async () => {
  expect(await deliveryEmailsOn(h.db)).toBe(false);
  expect((await ask()).status).toBe(404);
  const off = { ok: false, error: expect.stringContaining("switched off") };
  expect(await deliverAccounts({ orderId: "o", units: [{ deliverableId: "d", stockAccountId: "s" }], recipient: "a@example.test", requestKey: "12345678" })).toMatchObject(off);
  expect(await retryDelivery("d")).toMatchObject(off);
  expect(await sendDeliveryAgain("d")).toMatchObject(off);
  expect(await sendNewLink("d", "a@example.test", "I called them")).toMatchObject(off);
  expect(h.send).not.toHaveBeenCalled();
  expect(await h.db.select().from(s.accountDeliveries)).toHaveLength(0);
};

describe("account delivery needs both switches", () => {
  test("both off, as it ships", closed);
  test("server open, owner not yet", async () => {
    h.server = true;
    await closed();
  });
  test("owner on, server closed, and the owner can't turn it on while the server is closed", async () => {
    expect(await switchAccountDelivery(true)).toMatchObject({ ok: false });
    await h.db.insert(s.accountDeliverySettings).values({ id: "main", enabled: true });
    await closed();
  });
  test("both on opens it, off again closes it, and each is on record", async () => {
    h.server = true;
    expect(await switchAccountDelivery(true)).toEqual({ ok: true });
    expect(await deliveryEmailsOn(h.db)).toBe(true);
    expect(await (await ask()).json()).toEqual({ state: "invalid" });
    expect((await ask("https://elsewhere.example")).status).toBe(403);
    expect(await switchAccountDelivery(false)).toEqual({ ok: true });
    await closed();
    expect((await h.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, "account_delivery"))).map((a) => a.action).sort()).toEqual(["account_delivery.switched_off", "account_delivery.switched_on"]);
  });
});
