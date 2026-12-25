import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Fictional people, suppliers and money in an in-memory database. Nothing
// here can reach a bank, a supplier or ChatGPT.
const h = vi.hoisted(() => {
  process.env.CONNECTOR_OWNER_EMAILS = "Owner@example.test";
  process.env.APP_URL = "https://shop.example.test";
  return { db: null as unknown as Database, session: null as null | { user: { id: string; role: string; email: string } } };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: () => {}, get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { answerConnector, disconnectConnectorApp, setConnectorSwitch } from "@/actions/admin/connector";
import { adminLogin } from "@/actions/admin-login";
import { POST as registerRoute } from "@/app/api/connect/register/route";
import { POST as revokeRoute } from "@/app/api/connect/revoke/route";
import { POST as tokenRoute } from "@/app/api/connect/token/route";
import { GET as mcpGet, POST as mcpRoute } from "@/app/api/mcp/route";
import { GET as serverMeta } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resourceMeta } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import ApprovePage from "@/app/admin/connector/approve/page";
import { addDays } from "@/lib/admin/metrics-range";
import { MOVES_NO_MONEY } from "@/lib/connector/entries";
import { bearer, documentOk, newSecret, nextOk, pkceOk, redirectOk, resourceOk } from "@/lib/connector/rules";
import { checkRequest, createCode, findApp, isOwner, recentChanges, redeemCode, refreshGrant, registerApp, setSwitch, useGrant as takeGrant, type App, type Grant, type Params } from "@/lib/connector/store";
import { INSTRUCTIONS, TOOLS, runTool, toolList } from "@/lib/connector/tools";
import { clientIdOf, urls } from "@/lib/connector/urls";
import { asidFeed } from "@/lib/feeds/asid";
import { shopToday } from "@/lib/orders/status";
import { hashPassword } from "@/lib/password";
import { cancelPurchaseOrder, createPurchaseOrder, markOrdered, poEvents, recordPayment, recordReceipt, reversePayment } from "@/lib/purchasing/store";
import { config as proxyConfig } from "@/proxy";

const RESOURCE = "https://shop.example.test/api/mcp";
const BACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const NOW = new Date();
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const today = shopToday();
const yesterday = addDays(today, -1);

/** A different made-up secret in every column that must never leave. */
const SECRET = {
  token: ["sentinel", "supplier", "token"].join("-"),
  handle: "sentinel-contact-handle",
  supplierNote: "sentinel-supplier-note",
  poNote: "sentinel-po-note",
  cancel: "sentinel-cancel-reason",
  receiptNote: "sentinel-receipt-note",
  payNote: "sentinel-pay-note",
  payRef: "sentinel-pay-reference",
  payMethod: "sentinel-pay-method",
  cipher: "sentinel-ciphertext",
  finger: "sentinel-fingerprint",
  batch: "sentinel-batch",
  reject: "sentinel-rejection",
  flag: "sentinel-flag",
  hashU: "sentinel-username-hash",
  buyer: "sentinel-buyer@example.test",
  order: "SENTINELORDER",
  key: "sentinel-idempotency-key",
};

let db: Database;
let ownerId: string, otherAdminId: string, productId: string;
let n = 0;

async function person(email: string, role: "admin" | "partner" | "customer", signedIn = true) {
  const [u] = await db.insert(s.users).values({ email, role }).returning();
  if (signedIn) await signIn(u.id);
  return u.id;
}
const signIn = (userId: string) => db.insert(s.sessions).values({ sessionToken: `sess-${++n}`, userId, expires: later(60 * 24 * 90) });

beforeAll(async () => {
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  ownerId = await person("owner@example.test", "admin");
  otherAdminId = await person("staff@example.test", "admin");
  const [p] = await db.insert(s.products).values({ slug: "p", name: "P", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  productId = p.id;
  // A sale and a commission, to prove purchasing entries leave them alone.
  const buyer = await person(SECRET.buyer, "customer", false);
  await db.insert(s.orders).values({ orderCode: SECRET.order, userId: buyer, productId, quantity: 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "zelle", paymentStatus: "paid", paidAt: NOW } as never);
}, 120_000);

beforeEach(async () => {
  h.session = { user: { id: ownerId, role: "admin", email: "owner@example.test" } };
  await db.update(s.users).set({ role: "admin" }).where(eq(s.users.id, ownerId));
  await db.delete(s.connectorGrants);
  await db.delete(s.connectorApps);
  await setSwitch(db, ownerId, true, NOW);
});

const pair = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const ask = (clientId: string, challenge: string, more: Partial<Params> = {}): Params => ({ responseType: "code", clientId, redirectUri: BACK, challenge, method: "S256", state: "st", resource: RESOURCE, ...more });
const register = async () => (await registerApp(db, { client_name: "ChatGPT", redirect_uris: [BACK] }, NOW)) as App;

async function code(write = true, userId = ownerId) {
  const app = await register();
  const { verifier, challenge } = pair();
  const c = await createCode(db, userId, app, ask(app.clientId, challenge), write, RESOURCE, NOW);
  return { app, verifier, code: c! };
}
const redeem = (c: Awaited<ReturnType<typeof code>>, more: Partial<Parameters<typeof redeemCode>[1]> = {}, at = NOW) =>
  redeemCode(db, { code: c.code, clientId: c.app.clientId, redirectUri: BACK, verifier: c.verifier, resource: RESOURCE, ...more }, at);
async function connect(write = true) {
  const c = await code(write);
  const t = (await redeem(c))!;
  const grant = (await takeGrant(db, t.access_token, RESOURCE, NOW)) as Grant;
  return { ...c, t, grant };
}

type Json = Record<string, unknown>;
const caller =
  (grant: Grant, at = NOW) =>
  (name: string, args: unknown = {}, when = at) =>
    runTool(db, grant, name, args, when) as Promise<Json & { preview_id: string; preview: string[]; before: { supplier: Json; orders: Json[] }; after: { supplier: Json; orders: Json[] } }>;

async function supplier(name = `Fictional supplier ${++n}`) {
  const [x] = await db
    .insert(s.suppliers)
    .values({ name, defaultCostCents: 21000, contactHandle: SECRET.handle, notes: SECRET.supplierNote, accessToken: `${SECRET.token}-${++n}` })
    .returning();
  return x.id;
}
async function stock(supplierId: string, qty: number, more: Partial<typeof s.stockAccounts.$inferInsert> = {}) {
  const secret = Buffer.from(SECRET.cipher);
  const rows = await db
    .insert(s.stockAccounts)
    .values(
      Array.from({ length: qty }, () => ({
        supplierId, productId, ciphertext: secret, iv: secret, authTag: secret, reviewStatus: "pending" as const, fingerprint: SECRET.finger,
        batchId: SECRET.batch, rejectionReason: SECRET.reject, flagReason: SECRET.flag, usernameHash: `${SECRET.hashU}-${++n}`, ...more,
      })),
    )
    .returning({ id: s.stockAccounts.id });
  return rows.map((r) => r.id);
}
async function order(supplierId: string, units = 5, price = 21000, ordered = true, isTest = false) {
  const r = await createPurchaseOrder(db, { supplierId, units, unitPriceCents: price, paymentTerms: "prepay", expectedOn: null, notes: SECRET.poNote, isTest, actorUserId: ownerId, idempotencyKey: `${SECRET.key}-${++n}` });
  if (!r.ok) throw new Error(r.error);
  if (ordered) await markOrdered(db, r.id, ownerId);
  return { id: r.id, reference: r.reference };
}
const pay = (supplierId: string, purchaseOrderId: string | null, amountCents: number, more: Partial<Parameters<typeof recordPayment>[1]> = {}) =>
  recordPayment(db, { supplierId, purchaseOrderId, kind: "payment", amountCents, method: SECRET.payMethod, reference: null, paidOn: today, note: SECRET.payNote, actorUserId: ownerId, ...more });
const paymentsOf = (supplierId: string) => db.select().from(s.supplierPayments).where(eq(s.supplierPayments.supplierId, supplierId)).orderBy(s.supplierPayments.id);
const payment = (supplier_id: string, more: Json = {}) => ({ supplier_id, kind: "payment", transfer_total: "1050", lines: [{ amount: "1050" }], paid_on: today, ...more });

/** Every row of every table except the ones named, so "nothing else changed" means all of it. */
async function dump(skip: string[] = []) {
  const tables = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows as { tablename: string }[];
  const out: Record<string, string> = {};
  for (const { tablename: t } of tables) {
    if (skip.includes(t)) continue;
    const r = await db.execute(sql.raw(`select coalesce(string_agg(x::text, '|' order by x::text), '') as v from "${t}" x`));
    out[t] = createHash("sha256").update(String((r.rows[0] as { v: string }).v)).digest("hex");
  }
  return out;
}

describe("small rules", () => {
  test("ChatGPT over https is the only place to go back to", () => {
    for (const ok of [BACK, "https://chat.openai.com/aip/x/oauth/callback"]) expect(redirectOk(ok), ok).toBe(true);
    for (const no of ["https://chatgpt.com.evil.test/x", "https://evil.test/chatgpt.com", "http://chatgpt.com/x", "https://a@chatgpt.com/x", "https://a:b@chatgpt.com/x", "https://chatgpt.com:8443/x", "https://chatgpt.com/x#y", "javascript:alert(1)", "http://localhost/x", "https://chatgpt.com@evil.test/", "//chatgpt.com/x", ""])
      expect(redirectOk(no), no).toBe(false);
    expect([documentOk("https://chatgpt.com/oauth/client.json"), documentOk("https://169.254.169.254/x"), documentOk("https://chatgpt.com/")]).toEqual([true, false, false]);
  });
  test("proof, audience, the way back after signing in, and the bearer header", () => {
    const { verifier, challenge } = pair();
    expect([pkceOk(verifier, challenge), pkceOk(verifier, pair().challenge), pkceOk("short", challenge)]).toEqual([true, false, false]);
    expect([resourceOk(null, RESOURCE), resourceOk(`${RESOURCE}/`, RESOURCE), resourceOk("https://other.test/api/mcp", RESOURCE)]).toEqual([true, true, false]);
    expect(nextOk("/admin/connector/approve?client_id=x&state=%2F")).toBe(true);
    for (const no of ["//evil.test", "/admin/connector/approve", "/admin/connector/approve?x=\\\\evil", "https://evil.test/admin/connector/approve?x", "/admin/orders?x=1", null]) expect(nextOk(no), String(no)).toBe(false);
    const from = (v: string) => bearer(new Request(RESOURCE, { headers: { authorization: v } }));
    expect(from(`Bearer ${newSecret("accshopp_at")}`)).toBeTruthy();
    for (const v of ["Bearer x", `Bearer ${newSecret("accshopp_rt")}`, `Basic ${newSecret("accshopp_at")}`]) expect(from(v)).toBeNull();
    const jwt = (c: object) => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y`;
    expect(clientIdOf(new URLSearchParams({ client_assertion: jwt({ sub: "a", iss: "a" }) }))).toBe("a");
    expect(clientIdOf(new URLSearchParams({ client_assertion: jwt({ sub: "a", iss: "b" }) }))).toBe("");
  });
  test("the owner is an admin whose email is listed, and nobody else", () => {
    expect(isOwner({ role: "admin", email: "OWNER@example.test" })).toBe(true);
    for (const u of [{ role: "admin", email: "staff@example.test" }, { role: "partner", email: "owner@example.test" }, { role: "customer", email: "owner@example.test" }, null]) expect(isOwner(u)).toBe(false);
  });
  test("the proxy does not run on any machine address, and does on pages as before", () => {
    const match = new RegExp(`^${proxyConfig.matcher[0]}$`);
    for (const p of ["/api/mcp", "/api/connect/token", "/api/connect/register", "/api/connect/revoke", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/api/mcp"]) expect(match.test(p), p).toBe(false);
    for (const p of ["/accounts", "/admin/connector/approve"]) expect(match.test(p), p).toBe(true);
  });
  test("addresses come from APP_URL, never from the request", async () => {
    expect(await resourceMeta().json()).toMatchObject({ resource: RESOURCE, authorization_servers: ["https://shop.example.test"] });
    expect(await serverMeta().json()).toMatchObject({ issuer: "https://shop.example.test", authorization_endpoint: "https://shop.example.test/admin/connector/approve", code_challenge_methods_supported: ["S256"] });
  });
});

describe("who may connect", () => {
  test("off until the owner turns it on, and while off nothing answers", async () => {
    const { t, app } = await connect();
    const spare = await code();
    expect(await setConnectorSwitch(false)).toEqual({ ok: true });
    expect(await db.select().from(s.connectorGrants)).toHaveLength(0);
    expect(await db.select().from(s.connectorCodes)).toHaveLength(0);
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
    expect(await refreshGrant(db, { token: t.refresh_token, clientId: app.clientId, resource: RESOURCE }, NOW)).toBeNull();
    expect(await redeem(spare)).toBeNull();
    expect(await registerApp(db, { redirect_uris: [BACK] }, NOW)).toBe("off");
    expect(await checkRequest(db, ask(app.clientId, pair().challenge), RESOURCE)).toHaveProperty("problem");
    expect(await createCode(db, ownerId, app, ask(app.clientId, pair().challenge), true, RESOURCE, NOW)).toBeNull();
    expect((await mcpRoute(new Request(RESOURCE, { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await mcpGet(new Request(RESOURCE))).status).toBe(403);
    // On again does not bring an old token back.
    await setConnectorSwitch(true);
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
    // A shop that never touched the switch is off.
    await db.delete(s.connectorSettings);
    expect(await registerApp(db, { redirect_uris: [BACK] }, NOW)).toBe("off");
  });

  test("another admin, a partner and a customer can neither switch it nor approve", async () => {
    const app = await register();
    const p = ask(app.clientId, pair().challenge);
    const yes = new FormData();
    yes.set("answer", "connect");
    const partner = await person("partner@example.test", "partner");
    const customer = await person("customer@example.test", "customer");
    for (const [id, role, email] of [[otherAdminId, "admin", "staff@example.test"], [partner, "partner", "partner@example.test"], [customer, "customer", "customer@example.test"]] as const) {
      expect(await createCode(db, id, app, p, true, RESOURCE, NOW), email).toBeNull();
      expect(await setSwitch(db, id, false, NOW), email).toBe(false);
      h.session = { user: { id, role, email } };
      if (role === "admin") {
        expect(await setConnectorSwitch(false)).toHaveProperty("error");
        expect(await disconnectConnectorApp("x")).toHaveProperty("error");
        expect(await answerConnector(p, {}, yes)).toHaveProperty("error");
        expect(JSON.stringify(await ApprovePage({ searchParams: Promise.resolve({}) }))).toContain("Only the owner account");
      } else {
        await expect(setConnectorSwitch(false)).rejects.toThrow("NOT FOUND");
        await expect(answerConnector(p, {}, yes)).rejects.toThrow("NOT FOUND");
        expect(await ApprovePage({ searchParams: Promise.resolve({}) })).toBeNull();
      }
    }
    // A session that still says admin for someone the database no longer does.
    h.session = { user: { id: ownerId, role: "admin", email: "owner@example.test" } };
    await db.update(s.users).set({ role: "customer" }).where(eq(s.users.id, ownerId));
    expect(await answerConnector(p, {}, yes)).toHaveProperty("error");
    expect(await setConnectorSwitch(false)).toHaveProperty("error");
    expect(await db.select().from(s.connectorCodes)).toHaveLength(0);
  });

  test("the owner's answer goes back to the app, reads only unless entries were picked", async () => {
    const app = await register();
    const { verifier, challenge } = pair();
    const go = async (fields: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      const e = (await answerConnector(ask(app.clientId, challenge), {}, f).catch((x: Error) => x)) as Error;
      return new URL(e.message.replace("REDIRECT ", ""));
    };
    const no = await go({ answer: "no", access: "write" });
    expect([no.searchParams.get("error"), no.searchParams.get("code")]).toEqual(["access_denied", null]);
    for (const [access, scope] of [["", "purchasing.read"], ["read", "purchasing.read"], ["WRITE", "purchasing.read"], ["write", "purchasing.read purchasing.write"]]) {
      const to = await go({ answer: "connect", access });
      expect(`${to.origin}${to.pathname}`).toBe(BACK);
      expect([to.searchParams.get("state"), to.searchParams.get("iss")]).toEqual(["st", "https://shop.example.test"]);
      const t = await redeemCode(db, { code: to.searchParams.get("code"), clientId: app.clientId, redirectUri: BACK, verifier, resource: RESOURCE }, new Date());
      expect(t!.scope, access).toBe(scope);
    }
  });

  test("signing in on the approval page returns to it, and to nowhere else", async () => {
    await db.update(s.users).set({ passwordHash: hashPassword(["made", "up", "pass"].join("-")) }).where(eq(s.users.id, ownerId));
    const login = async (next?: string) => {
      const f = new FormData();
      f.set("email", "owner@example.test");
      f.set("password", ["made", "up", "pass"].join("-"));
      if (next) f.set("next", next);
      return ((await adminLogin(null, f).catch((x: Error) => x)) as Error).message;
    };
    expect(await login()).toBe("REDIRECT /admin");
    expect(await login("https://evil.test/")).toBe("REDIRECT /admin");
    expect(await login("/admin/connector/approve?client_id=x")).toBe("REDIRECT /admin/connector/approve?client_id=x");
  });

  test("a request is refused when any part of it is off, and never sent on to a strange address", async () => {
    const app = await register();
    const { challenge } = pair();
    expect(await checkRequest(db, ask(app.clientId, challenge), RESOURCE)).toHaveProperty("app");
    for (const m of [{ clientId: newSecret("accshopp_app") }, { clientId: "x" }, { redirectUri: "https://chatgpt.com/other" }, { redirectUri: `${BACK}/` }, { redirectUri: `${BACK}?x=1` }, { redirectUri: "https://evil.test/" }, { method: "plain" }, { method: "" }, { challenge: "x" }, { responseType: "token" }, { resource: "https://other.test/api/mcp" }])
      expect(await checkRequest(db, ask(app.clientId, challenge, m), RESOURCE), JSON.stringify(m)).toHaveProperty("problem");
    for (const uris of [["https://evil.test/x"], [BACK, "https://evil.test/x"], [], undefined, "x", Array(6).fill(BACK)]) expect(await registerApp(db, { redirect_uris: uris }, NOW)).toBe("invalid");
  });

  test("an app that describes itself must describe that same address, on a known host", async () => {
    const id = "https://chatgpt.com/oauth/client.json";
    expect(await findApp(db, id, async () => ({ client_id: id, client_name: "Chat\u202EGPT\n", redirect_uris: [BACK, "https://evil.test/"] }))).toEqual({ clientId: id, name: "Chat GPT", redirectUris: [BACK] });
    expect(await findApp(db, id, async () => ({ client_id: "https://chatgpt.com/other", redirect_uris: [BACK] }))).toBeNull();
    let fetched = false;
    for (const bad of ["https://10.0.0.1/client.json", "https://chatgpt.com.evil.test/client.json"]) expect(await findApp(db, bad, async () => (fetched = true))).toBeNull();
    expect(fetched).toBe(false);
  });

  test("strangers cannot fill the list of apps for long", async () => {
    const old = new Date(NOW.getTime() - 2 * 3600_000);
    const used = await connect();
    await db.insert(s.connectorApps).values(Array.from({ length: 199 }, () => ({ clientId: newSecret("accshopp_app"), name: "x", redirectUris: [BACK], createdAt: NOW })));
    expect(await registerApp(db, { redirect_uris: [BACK] }, NOW)).toBe("busy");
    await db.update(s.connectorApps).set({ createdAt: old });
    expect(await registerApp(db, { redirect_uris: [BACK] }, NOW)).toHaveProperty("clientId");
    expect(await findApp(db, used.app.clientId), "an app in use stays").toBeTruthy();
  });
});

describe("tokens", () => {
  test("a code works once, for its own app, address, proof and server, for five minutes", async () => {
    for (const wrong of [{ clientId: newSecret("accshopp_app") }, { redirectUri: "https://chatgpt.com/x" }, { verifier: pair().verifier }, { resource: "https://other.test/api/mcp" }]) {
      const c = await code();
      expect(await redeem(c, wrong)).toBeNull();
      expect(await redeem(c), "a failed try uses it up").toBeNull();
    }
    expect(await redeem(await code(), {}, later(6))).toBeNull();
    const c = await code();
    expect((await Promise.all([redeem(c), redeem(c)])).filter(Boolean)).toHaveLength(1);
  });

  test("only hashes are stored", async () => {
    const c = await code();
    const { t } = await connect();
    const kept = JSON.stringify([await db.select().from(s.connectorCodes), await db.select().from(s.connectorGrants), await db.select().from(s.auditLogs)]);
    for (const secret of [c.code, t.access_token, t.refresh_token]) expect(kept).not.toContain(secret);
  });

  test("tokens expire, rotate, never gain rights, and are only good for this server", async () => {
    const { t, app } = await connect(false);
    expect(await takeGrant(db, t.access_token, "https://other.test/api/mcp", NOW)).toBeNull();
    expect(await takeGrant(db, t.access_token, RESOURCE, later(61))).toBeNull();
    const again = (more: object = {}) => refreshGrant(db, { token: t.refresh_token, clientId: app.clientId, resource: RESOURCE, ...more }, later(61));
    expect(await again({ clientId: newSecret("accshopp_app") })).toBeNull();
    expect(await again({ resource: "https://other.test/api/mcp" })).toBeNull();
    const fresh = (await again())!;
    expect(fresh.scope).toBe("purchasing.read");
    expect(await again(), "the old refresh token is spent").toBeNull();
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW), "and so is the old access token").toBeNull();
    expect(await takeGrant(db, fresh.access_token, RESOURCE, later(62))).toMatchObject({ write: false });
    expect(await refreshGrant(db, { token: fresh.refresh_token, clientId: app.clientId, resource: RESOURCE }, later(61 + 31 * 24 * 60))).toBeNull();
  });

  test("a demoted owner stops at once, and stays disconnected when the role comes back", async () => {
    for (const how of ["call", "refresh"]) {
      const { t, app } = await connect();
      await db.update(s.users).set({ role: "customer" }).where(eq(s.users.id, ownerId));
      if (how === "call") expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
      else expect(await refreshGrant(db, { token: t.refresh_token, clientId: app.clientId, resource: RESOURCE }, NOW)).toBeNull();
      await db.update(s.users).set({ role: "admin" }).where(eq(s.users.id, ownerId));
      expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
      expect(await db.select().from(s.connectorGrants)).toHaveLength(0);
    }
  });

  test("signing out everywhere ends it; signing out of one device does not", async () => {
    await signIn(ownerId);
    const { t } = await connect();
    const [one] = await db.select().from(s.sessions).where(eq(s.sessions.userId, ownerId));
    await db.delete(s.sessions).where(eq(s.sessions.sessionToken, one.sessionToken));
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeTruthy();
    await db.delete(s.sessions).where(eq(s.sessions.userId, ownerId));
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
    await signIn(ownerId);
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBeNull();
  });

  test("sixty calls a minute", async () => {
    const { t } = await connect();
    for (let i = 1; i < 60; i++) expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).not.toBe("too_many");
    expect(await takeGrant(db, t.access_token, RESOURCE, NOW)).toBe("too_many");
    expect(await takeGrant(db, t.access_token, RESOURCE, later(1))).not.toBe("too_many");
  });
});

describe("over the wire", () => {
  const post = (url: string, body: BodyInit, headers: Record<string, string> = {}) => new Request(url, { method: "POST", body, headers });
  const rpc = async (token: string, method: string, params?: unknown) => {
    const r = await mcpRoute(post(RESOURCE, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), { authorization: `Bearer ${token}` }));
    return { status: r.status, body: await r.json() };
  };

  test("the whole journey: register, approve, token, call, refresh, revoke", async () => {
    const no = await mcpRoute(post(RESOURCE, "{}"));
    expect(no.status).toBe(401);
    expect(no.headers.get("www-authenticate")).toContain(`resource_metadata="${urls().metadata}"`);
    const reg = await registerRoute(post(urls().register, JSON.stringify({ client_name: "ChatGPT", redirect_uris: [BACK] })));
    expect(reg.status).toBe(201);
    const { client_id } = await reg.json();
    const { verifier, challenge } = pair();
    const app = (await findApp(db, client_id))!;
    const c = (await createCode(db, ownerId, app, ask(client_id, challenge), true, RESOURCE, new Date()))!;
    const form = (f: Record<string, string>) => tokenRoute(post(urls().token, new URLSearchParams(f)));
    expect(await (await form({ grant_type: "authorization_code", code: c, client_id, redirect_uri: BACK, code_verifier: verifier, resource: "https://other.test" })).json()).toEqual({ error: "invalid_target" });
    const t = await (await form({ grant_type: "authorization_code", code: c, client_id, redirect_uri: BACK, code_verifier: verifier, resource: RESOURCE })).json();
    expect((await rpc(t.access_token, "initialize", { protocolVersion: "2025-06-18" })).body.result.serverInfo.name).toBe("ACCSHOPP purchasing");
    expect((await rpc(t.access_token, "tools/list")).body.result.tools).toHaveLength(Object.keys(TOOLS).length);
    expect((await rpc(t.access_token, "tools/call", { name: "get_balances" })).body.result.isError).toBe(false);
    const t2 = await (await form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id })).json();
    expect((await rpc(t.access_token, "ping")).status).toBe(401);
    expect((await rpc(t2.access_token, "ping")).status).toBe(200);
    expect((await revokeRoute(post(urls().revoke, new URLSearchParams({ token: t2.access_token })))).status).toBe(200);
    expect((await rpc(t2.access_token, "ping")).status).toBe(401);
    expect(await (await form({ grant_type: "password", username: "x" })).json()).toEqual({ error: "unsupported_grant_type" });
  });

  test("a failure inside says nothing about it, in the answer or in the log", async () => {
    const { t } = await connect();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const loud = ["secret", "query", "value"].join("-");
    const spy = vi.spyOn(TOOLS.get_balances, "read").mockImplementation(async () => {
      throw Object.assign(new Error(`Failed query: ${loud}`), { code: "XX000" });
    });
    const r = await rpc(t.access_token, "tools/call", { name: "get_balances" });
    spy.mockRestore();
    expect(r.body.result.isError).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`${loud}|XX000|at .*\\.ts`));
    expect(JSON.stringify(log.mock.calls)).not.toContain(loud);
    // The sign-in addresses keep quiet too.
    const spied = vi.spyOn(db, "transaction").mockRejectedValue(new Error(`Failed query: ${loud}`));
    const forms = [tokenRoute(post(urls().token, new URLSearchParams({ grant_type: "refresh_token", refresh_token: newSecret("accshopp_rt") }))), revokeRoute(post(urls().revoke, new URLSearchParams({ token: newSecret("accshopp_at") })))];
    for (const f of await Promise.all(forms)) expect([f.status, await f.json()]).toEqual([500, { error: "server_error" }]);
    spied.mockRestore();
    expect(JSON.stringify(log.mock.calls)).not.toContain(loud);
    log.mockRestore();
    const bad = await mcpRoute(post(RESOURCE, "{not json", { authorization: `Bearer ${t.access_token}` }));
    expect((await bad.json()).error.message).toBe("Parse error");
  });
});

describe("what it can see", () => {
  test("no output, preview, receipt, error or tool text holds anything private", async () => {
    const sup = await supplier();
    const a = await order(sup);
    const b = await order(sup, 2);
    const first = await stock(sup, 2);
    await recordReceipt(db, { poId: a.id, stockAccountIds: first, receivedOn: today, note: SECRET.receiptNote, actorUserId: ownerId, idempotencyKey: `${SECRET.key}-r` });
    await db.update(s.stockAccounts).set({ reviewStatus: "approved" }).where(eq(s.stockAccounts.id, first[0]));
    await db.update(s.stockAccounts).set({ reviewStatus: "rejected" }).where(eq(s.stockAccounts.id, first[1]));
    const loose = await stock(sup, 2);
    const p = await pay(sup, a.id, 42000, { reference: SECRET.payRef });
    if (!p.ok) throw new Error(p.error);
    await reversePayment(db, p.id, SECRET.payNote, ownerId);
    const live = await pay(sup, a.id, 5000, { reference: SECRET.payRef });
    await cancelPurchaseOrder(db, b.id, SECRET.cancel, ownerId);

    const go = caller((await connect()).grant);
    const out: unknown[] = [toolList({ write: true, groups: [] }), INSTRUCTIONS];
    const names = Object.entries(TOOLS).filter(([, t]) => t.read).map(([k]) => k);
    for (const name of names) for (const args of [{ supplier_id: sup }, {}]) out.push(await go(name, args).catch((e: Error & { data?: unknown }) => [e.message, e.data]));
    const made = [
      await go("prepare_purchase_order", { supplier_id: sup, units: 1, price_each: "210", terms: "prepay" }),
      await go("prepare_delivery", { purchase_order_id: a.id, stock_account_ids: loose, received_on: today }),
      await go("prepare_reversal", { payment_id: (live as { id: string }).id, reason: "Wrong amount" }),
    ];
    out.push(...made, await go("prepare_payment", payment(sup, { transfer_total: "50", lines: [{ amount: "50" }] })).catch((e: Error & { data?: unknown }) => [e.message, e.data]));
    out.push(await go("confirm_entry", { preview_id: made[1].preview_id }));
    const all = JSON.stringify(out);
    for (const [k, v] of Object.entries(SECRET)) expect(all, k).not.toContain(v);
    expect(all).not.toMatch(/access_?token"|ciphertext|fingerprint|credential|"notes"|"note":"sentinel|customer_|username"|email"/i);
    // It did return the real things.
    expect(all).toContain(a.reference);
    expect(await go("list_purchase_orders", { supplier_id: sup })).toMatchObject({ total: 2, orders: [{ order: b.reference, status: "Cancelled" }, { order: a.reference, units_ordered: 5, units_accepted: 1, units_rejected: 1, price_each: "$210", received_value: "$210" }] });
    expect(await go("list_unlinked_stock", { supplier_id: sup })).toEqual({ total: 0, accounts: [] });
    const [more] = await stock(sup, 1);
    expect(await go("list_unlinked_stock", { supplier_id: sup })).toEqual({ total: 1, accounts: [{ stock_account_id: more, added_on: today, linked: false }] });
    const sellers = (await go("list_suppliers")) as unknown as { suppliers: Json[] };
    for (const x of sellers.suppliers) expect(Object.keys(x).sort()).toEqual(["active", "name", "supplier_id", "usual_price"]);
  });

  test("the catalogue is four prepare tools, one confirm and reads, labelled honestly", () => {
    const names = Object.keys(TOOLS);
    expect(names.filter((x) => x.startsWith("prepare_")).sort()).toEqual(["prepare_delivery", "prepare_payment", "prepare_purchase_order", "prepare_reversal"]);
    expect(names.join(" ")).not.toMatch(/delete|send|transfer|message|cancel|edit|update|export|setting/);
    for (const t of toolList({ write: true, groups: [] })) {
      const reads = /^(list|get)_/.test(t.name);
      expect(t.annotations, t.name).toEqual({ readOnlyHint: reads, destructiveHint: t.name === "confirm_entry", idempotentHint: reads || t.name === "confirm_entry", openWorldHint: false });
      expect(t.inputSchema, t.name).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(toolList({ write: false, groups: [] }).every((t) => t.annotations.readOnlyHint)).toBe(true);
    expect(TOOLS.confirm_entry.description).toContain("only after the owner said yes to that exact preview");
  });

  test("a reads only connection cannot prepare or confirm", async () => {
    const sup = await supplier();
    const writer = await connect();
    const v = await caller(writer.grant)("prepare_payment", payment(sup));
    const go = caller((await connect(false)).grant);
    await expect(go("prepare_payment", payment(sup))).rejects.toThrow("can only read");
    await expect(go("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("can only read");
    for (const name of ["__proto__", "constructor", "record_payment", 7]) await expect(go(name as string)).rejects.toThrow("no such tool");
  });

  test("nothing on screen uses a long dash or a hex color", () => {
    const dir = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? dir(join(d, e.name)) : [join(d, e.name)]));
    const files = [...dir("src/lib/connector"), ...dir("src/app/admin/connector"), ...dir("src/app/api/connect"), "src/app/api/mcp/route.ts", "src/components/admin/connector.tsx", "src/actions/admin/connector.ts"];
    for (const f of files) {
      expect(existsSync(f)).toBe(true);
      expect(readFileSync(f, "utf8"), f).not.toMatch(/[\u2013\u2014]|#[0-9a-fA-F]{3,8}\b|\bACCSHOP\b/);
    }
  });
});

describe("previews and saving", () => {
  test("a purchase order: shown first, saved once as a draft, with its history and audit", async () => {
    const sup = await supplier();
    const { grant } = await connect();
    const go = caller(grant);
    const before = await dump(["connector_previews"]);
    const v = await go("prepare_purchase_order", { supplier_id: sup, units: 5, price_each: "210.50", terms: "prepay", expected_on: addDays(today, 5), note: "Five for Friday" });
    expect(await dump(["connector_previews"]), "preparing writes nothing but the preview").toEqual(before);
    expect(v.preview.join(" ")).toMatch(/5 accounts at \$210\.50 each, \$1,052\.50 in total.*draft/);
    const r = await go("confirm_entry", { preview_id: v.preview_id });
    const [po] = await db.select().from(s.purchaseOrders).where(eq(s.purchaseOrders.supplierId, sup));
    expect(po).toMatchObject({ units: 5, unitPriceCents: 21050, status: "draft", createdBy: ownerId, notes: "Five for Friday", isTest: false });
    expect(r).toMatchObject({ saved: true, order: po.reference, after: v.after });
    expect(v.preview[0]).toContain(po.reference);
    expect((await poEvents(db, po.id)).map((e) => [e.action, e.actorUserId, e.detail.via])).toEqual([["created", ownerId, "connector"]]);
    const [log] = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, po.id));
    expect(log).toMatchObject({ action: "purchase_order.created", actorUserId: ownerId, metadata: { via: "connector", app: "ChatGPT" } });
    expect((await recentChanges(db))[0]).toMatchObject({ who: "owner@example.test", app: "ChatGPT", what: expect.stringContaining(po.reference) });
  });

  test("a delivery links that supplier's stock and follows the shop's own rules", async () => {
    const sup = await supplier();
    const other = await supplier();
    const po = await order(sup, 2);
    const ids = await stock(sup, 3);
    const [foreign] = await stock(other, 1);
    const [legacy] = await stock(sup, 1, { reviewStatus: "legacy_unverified" });
    const go = caller((await connect()).grant);
    const d = (stock_account_ids: string[], more: Json = {}) => go("prepare_delivery", { purchase_order_id: po.id, stock_account_ids, received_on: today, ...more });
    await expect(d(ids), "more than the order expects").rejects.toThrow("Only 2 more units are owed");
    await expect(d([ids[0], foreign])).rejects.toThrow("another supplier");
    await expect(d([legacy])).rejects.toThrow("before reviews began");
    await expect(d([ids[0], ids[0]])).rejects.toThrow("listed twice");
    await expect(d([ids[0]], { received_on: addDays(today, 1) })).rejects.toThrow("not in the future");
    await expect(go("prepare_delivery", { purchase_order_id: (await order(sup, 1, 21000, false)).id, stock_account_ids: [ids[0]], received_on: today })).rejects.toThrow("Mark the order as ordered");
    expect(await db.select().from(s.purchaseReceipts).where(eq(s.purchaseReceipts.purchaseOrderId, po.id))).toHaveLength(0);
    const v = await d(ids.slice(0, 2));
    expect(v.preview.join(" ")).toContain("cannot be undone");
    expect([v.before.orders[0].units_due, v.after.orders[0].units_due]).toEqual([2, 0]);
    await go("confirm_entry", { preview_id: v.preview_id });
    const rows = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.supplierId, sup));
    expect(rows.filter((r) => r.purchaseReceiptId).map((r) => r.id).sort()).toEqual(ids.slice(0, 2).sort());
    expect(rows.every((r) => r.reviewStatus !== "approved"), "linking approves nothing").toBe(true);
    expect((await poEvents(db, po.id)).filter((e) => e.detail.via).map((e) => e.action)).toEqual(expect.arrayContaining(["receipt_recorded", "status_changed"]));
  });

  test("a payment, then its reversal, end where they started", async () => {
    const sup = await supplier();
    const po = await order(sup);
    const go = caller((await connect()).grant);
    const v = await go("prepare_payment", payment(sup, { kind: "advance", lines: [{ purchase_order_id: po.id, amount: 1050 }], method: "Zelle", note: "Five accounts" }));
    expect(v.preview[0]).toBe(MOVES_NO_MONEY);
    expect([v.before.supplier.unused_advance, v.after.supplier.unused_advance]).toEqual(["$0", "$1,050"]);
    const r = (await go("confirm_entry", { preview_id: v.preview_id })) as unknown as { entries: { id: string }[]; money: string };
    expect(r.money).toBe("No money was moved.");
    const [row] = await paymentsOf(sup);
    expect(row).toMatchObject({ id: r.entries[0].id, kind: "advance", amountCents: 105000, purchaseOrderId: po.id, createdBy: ownerId, paidOn: today, note: "Five accounts", isTest: false });
    await expect(go("prepare_reversal", { payment_id: row.id, reason: "x" })).rejects.toThrow("reason");
    await expect(go("prepare_reversal", { payment_id: row.id })).rejects.toThrow("reason");
    const back = await go("prepare_reversal", { payment_id: row.id, reason: "Typed the wrong amount" });
    expect(back.after.supplier).toEqual(v.before.supplier);
    await go("confirm_entry", { preview_id: back.preview_id });
    const rows = await paymentsOf(sup);
    expect(rows.map((x) => x.amountCents)).toEqual([105000, -105000]);
    expect(rows[1].reversesId).toBe(row.id);
    await expect(go("prepare_reversal", { payment_id: row.id, reason: "Again" })).rejects.toThrow("already recorded");
    await expect(go("prepare_reversal", { payment_id: rows[1].id, reason: "Undo the undo" })).rejects.toThrow("can't itself be reversed");
    expect((await poEvents(db, po.id)).filter((e) => e.detail.via).map((e) => e.action).sort()).toEqual(["payment_recorded", "payment_reversed"]);
    expect(await go("list_payments", { supplier_id: sup })).toMatchObject({ total: 2, payments: expect.arrayContaining([expect.objectContaining({ payment_id: row.id, reversed: true }), expect.objectContaining({ reverses_payment_id: row.id, amount: "-$1,050" })]) });
    const refund = await pay(sup, null, 700, { kind: "refund" });
    await expect(go("prepare_reversal", { payment_id: (refund as { id: string }).id, reason: "Not here" })).rejects.toThrow("Only a payment or an advance");
  });

  test("one transfer over several orders: all lines or none, and to the cent", async () => {
    const sup = await supplier();
    const [a, b, c] = [await order(sup), await order(sup), await order(sup)];
    const foreign = await order(await supplier());
    const go = caller((await connect()).grant);
    const split = (total: string, amounts: [string | null, string][], more: Json = {}) =>
      go("prepare_payment", payment(sup, { transfer_total: total, lines: amounts.map(([purchase_order_id, amount]) => ({ purchase_order_id, amount })), reference: "TR-1", ...more }));
    await expect(split("2100.01", [[a.id, "1050"], [b.id, "1050"]])).rejects.toThrow("The lines add up to $2,100, but the transfer is $2,100.01");
    await expect(split("2099.99", [[a.id, "1050"], [b.id, "1050"]])).rejects.toThrow("must be the same");
    await expect(split("2100", [[a.id, "1050"], [a.id, "1050"]])).rejects.toThrow("same order");
    await expect(split("2100", [[a.id, "1050"], [foreign.id, "1050"]])).rejects.toThrow("another supplier");
    await expect(split("6", Array.from({ length: 6 }, () => [null, "1"] as [null, string]))).rejects.toThrow(/lines/);
    await expect(split("0", [[a.id, "0"]])).rejects.toThrow("positive amount");
    await expect(split("-5", [[a.id, "-5"]])).rejects.toThrow("positive amount");
    await expect(split("1.005", [[a.id, "1.005"]])).rejects.toThrow("two decimals");
    expect(await paymentsOf(sup)).toHaveLength(0);
    // Two equal lines of one transfer are not duplicates of each other.
    const v = await split("2600.10", [[a.id, "1050"], [b.id, "1050"], [c.id, "500.10"]]);
    expect(v.preview.join(" ")).not.toContain("Warning");
    await go("confirm_entry", { preview_id: v.preview_id });
    const rows = await paymentsOf(sup);
    expect(rows.map((r) => r.amountCents).sort()).toEqual([105000, 105000, 50010].sort());
    expect(rows.every((r) => r.reference === "TR-1" && /Part \d of 3 of one \$2,600\.10 transfer/.test(r.note!))).toBe(true);
  });

  test("when a late line cannot be saved, the lines before it are not either", async () => {
    const sup = await supplier();
    const [a, b] = [await order(sup), await order(sup)];
    const go = caller((await connect()).grant);
    const v = await go("prepare_payment", payment(sup, { transfer_total: "300", lines: [{ purchase_order_id: a.id, amount: "100" }, { purchase_order_id: b.id, amount: "200" }] }));
    // Something else already holds the second line's key.
    const key = `connector:${createHash("sha256").update(v.preview_id).digest("hex")}:2`;
    const other = await supplier();
    await pay(other, null, 111, { idempotencyKey: key });
    await expect(go("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("Nothing was saved");
    expect(await paymentsOf(sup)).toHaveLength(0);
    expect(await db.select().from(s.auditLogs).where(sql`${s.auditLogs.metadata}->>'transferCents' = '30000'`)).toHaveLength(0);
  });

  test("a likely duplicate is shown and needs an explicit yes, however it was split before", async () => {
    const sup = await supplier();
    const [a, b] = [await order(sup), await order(sup)];
    const go = caller((await connect()).grant);
    await pay(sup, a.id, 60000);
    await pay(sup, b.id, 45000);
    const said = async (args: Json) => (await go("prepare_payment", args).catch((e: unknown) => e)) as Error & { data?: { matches: unknown[] } };
    const one = await said(payment(sup, { transfer_total: "600", lines: [{ amount: "600" }] }));
    expect([one.message.includes("already recorded"), one.data!.matches]).toEqual([true, [expect.objectContaining({ amount: "$600", order: a.reference })]]);
    expect((await said(payment(sup))).data!.matches, "the same day adds up to this total").toHaveLength(2);
    expect((await said(payment(sup, { kind: "advance", transfer_total: "450", lines: [{ amount: "450" }] }))).data!.matches).toHaveLength(1);
    const yes = await go("prepare_payment", payment(sup, { transfer_total: "600", lines: [{ amount: "600" }], confirmedNotDuplicate: true }));
    expect(yes.preview.join(" ")).toMatch(/Warning: This looks like \$600 recorded for/);
    await go("confirm_entry", { preview_id: yes.preview_id });
    expect(await paymentsOf(sup)).toHaveLength(3);
    // Another day is another payment.
    expect((await go("prepare_payment", payment(sup, { paid_on: yesterday }))).preview.join(" ")).not.toContain("Warning");
  });

  test("dates: today is fine, tomorrow and nonsense are not", async () => {
    const sup = await supplier();
    const go = caller((await connect()).grant);
    for (const paid_on of [addDays(today, 1), "2099-01-01", "2026-02-30", "12/24/2026", ""]) await expect(go("prepare_payment", payment(sup, { paid_on })), paid_on).rejects.toThrow();
    expect(await go("prepare_payment", payment(sup, { paid_on: today }))).toHaveProperty("preview_id");
  });

  test("practice orders stay out of the totals and never mix with real ones", async () => {
    const sup = await supplier();
    const [real, practice] = [await order(sup), await order(sup, 5, 21000, true, true)];
    const go = caller((await connect()).grant);
    await expect(go("prepare_payment", payment(sup, { transfer_total: "20", lines: [{ purchase_order_id: real.id, amount: "10" }, { purchase_order_id: practice.id, amount: "10" }] }))).rejects.toThrow("cannot mix");
    const v = await go("prepare_payment", payment(sup, { lines: [{ purchase_order_id: practice.id, amount: "1050" }] }));
    expect(v.preview.join(" ")).toContain("practice order");
    expect(v.after.supplier).toEqual(v.before.supplier);
  });
});

describe("attacks on confirming", () => {
  const saved = async (sup: string) => (await paymentsOf(sup)).length;

  test("ten minutes and not a moment more, but a receipt is always there", async () => {
    const sup = await supplier();
    const go = caller((await connect()).grant);
    const v = await go("prepare_payment", payment(sup));
    expect(v.expires_at).toBe(later(10).toISOString());
    await expect(go("confirm_entry", { preview_id: v.preview_id }, later(10))).rejects.toThrow("older than 10 minutes");
    expect(await saved(sup)).toBe(0);
    const first = await go("confirm_entry", { preview_id: v.preview_id }, new Date(later(10).getTime() - 1));
    const second = await go("confirm_entry", { preview_id: v.preview_id }, later(600));
    expect(second).toEqual({ ...first, note: "This was already saved. Nothing was added twice." });
    expect(await saved(sup)).toBe(1);
  });

  test("two confirms at once save once and give the same receipt", async () => {
    const sup = await supplier();
    const go = caller((await connect()).grant);
    const v = await go("prepare_payment", payment(sup));
    const all = (await Promise.all(Array.from({ length: 5 }, () => go("confirm_entry", { preview_id: v.preview_id })))) as unknown as { entries: { id: string }[] }[];
    expect(new Set(all.map((r) => r.entries[0].id)).size).toBe(1);
    expect(await saved(sup)).toBe(1);
    expect(await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, all[0].entries[0].id))).toHaveLength(1);
  });

  test("a preview belongs to the connection and the person it was made for", async () => {
    const sup = await supplier();
    const mine = await connect();
    const v = await caller(mine.grant)("prepare_payment", payment(sup));
    await expect(caller((await connect()).grant)("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("not found");
    await expect(caller({ ...mine.grant, userId: otherAdminId })("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("no longer connected");
    for (const preview_id of [newSecret("accshopp_preview"), "", "x", `${v.preview_id}x`]) await expect(caller(mine.grant)("confirm_entry", { preview_id })).rejects.toThrow("not found");
    expect(await saved(sup)).toBe(0);
  });

  test("confirm takes an id and nothing else, and a changed preview row is refused", async () => {
    const sup = await supplier();
    const go = caller((await connect()).grant);
    const v = await go("prepare_payment", payment(sup));
    await expect(go("confirm_entry", { preview_id: v.preview_id, transfer_total: "1" })).rejects.toThrow(/transfer_total/);
    await expect(go("prepare_payment", payment(sup, { actorUserId: otherAdminId }))).rejects.toThrow(/actorUserId/);
    const [row] = await db.select().from(s.connectorPreviews).where(eq(s.connectorPreviews.id, v.preview_id));
    await db.update(s.connectorPreviews).set({ input: { ...row.input, totalCents: 100, lines: [{ purchaseOrderId: null, amountCents: 100 }] } }).where(eq(s.connectorPreviews.id, v.preview_id));
    await expect(go("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("records changed");
    // A change the totals would not show is caught too.
    for (const change of [{ paidOn: yesterday }, { note: "Not what was shown" }, { reference: "X" }, { kind: "advance" }]) {
      const w = await go("prepare_payment", payment(sup));
      await db.update(s.connectorPreviews).set({ input: { ...row.input, ...change } }).where(eq(s.connectorPreviews.id, w.preview_id));
      await expect(go("confirm_entry", { preview_id: w.preview_id }), JSON.stringify(change)).rejects.toThrow("records changed");
    }
    expect(await saved(sup)).toBe(0);
  });

  test("any change to the records it was worked out from means a new preview", async () => {
    const sup = await supplier();
    const po = await order(sup);
    const go = caller((await connect()).grant);
    const linked = await stock(sup, 1);
    await recordReceipt(db, { poId: po.id, stockAccountIds: linked, receivedOn: today, note: null, actorUserId: ownerId });
    const changes: [string, () => Promise<unknown>][] = [
      ["a payment", () => pay(sup, null, 777)],
      ["the same payment typed in by hand", () => pay(sup, null, 105000, { paidOn: yesterday })],
      ["a new order", () => order(sup)],
      ["an approval", () => db.update(s.stockAccounts).set({ reviewStatus: "approved" }).where(eq(s.stockAccounts.id, linked[0]))],
      ["a cancelled order", () => cancelPurchaseOrder(db, po.id, "No longer needed", ownerId)],
    ];
    for (const [what, change] of changes) {
      const v = await go("prepare_payment", payment(sup, { transfer_total: "33.10", lines: [{ amount: "33.10" }] }));
      await change();
      const had = await saved(sup);
      await expect(go("confirm_entry", { preview_id: v.preview_id }), what).rejects.toThrow("records changed");
      expect(await saved(sup), what).toBe(had);
    }
    // Another supplier's business is not this one's.
    const v = await go("prepare_payment", payment(sup, { transfer_total: "33.10", lines: [{ amount: "33.10" }] }));
    await pay(await supplier(), null, 123);
    expect(await go("confirm_entry", { preview_id: v.preview_id })).toMatchObject({ saved: true });
  });

  test("stock taken by another delivery, or an order number taken meanwhile, is refused", async () => {
    const sup = await supplier();
    const [a, b] = [await order(sup), await order(sup)];
    const ids = await stock(sup, 1);
    const go = caller((await connect()).grant);
    const d = await go("prepare_delivery", { purchase_order_id: a.id, stock_account_ids: ids, received_on: today });
    await recordReceipt(db, { poId: b.id, stockAccountIds: ids, receivedOn: today, note: null, actorUserId: ownerId });
    await expect(go("confirm_entry", { preview_id: d.preview_id })).rejects.toThrow("records changed");
    const v = await go("prepare_purchase_order", { supplier_id: sup, units: 1, price_each: "210", terms: "prepay" });
    await order(await supplier());
    await expect(go("confirm_entry", { preview_id: v.preview_id })).rejects.toThrow("records changed");
  });

  test("switched off, disconnected, demoted or signed out between preview and yes: nothing is saved", async () => {
    const sup = await supplier();
    const ends: [string, (g: Grant) => Promise<unknown>][] = [
      ["off", () => setConnectorSwitch(false)],
      ["disconnected", (g) => disconnectConnectorApp(g.id)],
      ["demoted", () => db.update(s.users).set({ role: "partner" }).where(eq(s.users.id, ownerId))],
      ["signed out", () => db.delete(s.sessions).where(eq(s.sessions.userId, ownerId))],
    ];
    for (const [what, end] of ends) {
      const { grant } = await connect();
      const v = await caller(grant)("prepare_payment", payment(sup));
      await end(grant);
      // The call had already passed the front door when this happened.
      await expect(caller(grant)("confirm_entry", { preview_id: v.preview_id }), what).rejects.toThrow("Nothing was saved");
      await db.update(s.users).set({ role: "admin" }).where(eq(s.users.id, ownerId));
      await signIn(ownerId);
      await setSwitch(db, ownerId, true, NOW);
    }
    expect(await saved(sup)).toBe(0);
  });

  test("sales, commissions, partners and the business summary do not move", async () => {
    const sup = await supplier();
    const po = await order(sup, 3);
    const ids = await stock(sup, 2);
    const go = caller((await connect()).grant);
    const mine = ["purchase_orders", "purchase_order_events", "purchase_receipts", "supplier_payments", "stock_accounts", "audit_logs", "connector_previews"];
    const at = new Date();
    const [rows, feed] = [await dump(mine), await asidFeed(db, at)];
    const prepared = [
      ["prepare_payment", payment(sup, { lines: [{ purchase_order_id: po.id, amount: "1050" }] })],
      ["prepare_delivery", { purchase_order_id: po.id, stock_account_ids: ids, received_on: today }],
      ["prepare_purchase_order", { supplier_id: sup, units: 4, price_each: "200", terms: "after_receipt" }],
    ] as const;
    for (const [name, args] of prepared) {
      const v = await go(name, args);
      if (name === "prepare_payment") expect(await asidFeed(db, at), "a preview changes no figure").toEqual(feed);
      await go("confirm_entry", { preview_id: v.preview_id });
    }
    expect(await dump(mine)).toEqual(rows);
    const after = await asidFeed(db, at);
    // Only what the entries are about: units due, what is owed, and accounts that stood on no delivery.
    const strip = (f: typeof feed) => ({
      ...f,
      attention: f.attention.filter((x) => x.key !== "unlinked-stock"),
      position: { ...f.position, supplierPayableCents: 0, supplierUnitsOwed: 0 },
      suppliers: f.suppliers.map((x) => ({ ...x, unitsOwed: 0, deliveries: 0, avgLeadDays: 0 })),
    });
    expect(strip(after)).toEqual(strip(feed));
    const loose = (f: typeof feed) => f.attention.find((x) => x.key === "unlinked-stock")?.count ?? 0;
    expect(loose(after)).toBe(loose(feed) - 2);
    expect(after.month).toEqual(feed.month);
    expect(await db.select().from(s.stockAccounts).where(and(eq(s.stockAccounts.supplierId, sup), eq(s.stockAccounts.used, true)))).toHaveLength(0);
  });
});

test("a preview and its receipt outlive a restart", async () => {
  const files = new PGlite();
  const open = async () => drizzle(files, { schema: s }) as unknown as Database;
  const main = h.db;
  try {
    h.db = db = await open();
    await migrate(db as never, { migrationsFolder: "drizzle" });
    ownerId = await person("owner@example.test", "admin");
    await setSwitch(db, ownerId, true, NOW);
    const sup = await supplier();
    const { t } = await connect();
    const again = async () => {
      // A new process: new database handle, and only the token to go by.
      h.db = db = await open();
      return caller((await takeGrant(db, t.access_token, RESOURCE, NOW)) as Grant);
    };
    const v = await (await again())("prepare_payment", payment(sup));
    const first = await (await again())("confirm_entry", { preview_id: v.preview_id });
    const second = await (await again())("confirm_entry", { preview_id: v.preview_id });
    expect(second).toMatchObject({ entries: (first as Json).entries });
    expect(await paymentsOf(sup)).toHaveLength(1);
  } finally {
    h.db = db = main;
  }
}, 60_000);
