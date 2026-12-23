import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The student's side, through the real routes and the real sign-in client. Discord and every person are made up.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  process.env.DISCORD_BOT_TOKEN = "made-up-bot-token";
  return { db: null as unknown as Database, jar: new Map<string, string>(), session: null as null | { user: { id: string; role: string } } };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => h.jar.set(name, value),
  }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { NextResponse } from "next/server";
import { GET as callback } from "@/app/api/claim/callback/route";
import { POST as openRoute } from "@/app/api/claim/open/route";
import { POST as startRoute } from "@/app/api/claim/start/route";
import { GET as cronRoute } from "@/app/api/cron/tickets/route";
import ClaimPage from "@/app/claim/[token]/page";
import PortalHome from "@/app/partner-portal/(workspace)/page";
import DistributePage from "@/app/partner-portal/(workspace)/units/[slotId]/distribute/page";
import { portalDistribute, portalFindTickets, portalStopSend } from "@/actions/portal-delivery";
import { portalOpenUnit } from "@/actions/portal";
import { env } from "@/lib/env";
import { CLAIM_OPENS_PER_HOUR, CLAIM_SESSION_MS, CLAIM_WINDOW_MS, REACCESS_WINDOW_MS, setDeliverySwitch } from "@/lib/delivery/config";
import { CLAIM_TEXT, type ClaimState } from "@/lib/delivery/claim-text";
import { claimView, openClaim, startClaimSession, type OpenResult } from "@/lib/delivery/claims";
import { distributeUnit, revokeSend } from "@/lib/delivery/distributions";
import { discordNoticeSender } from "@/lib/delivery/notice";
import { liveReader } from "@/lib/delivery/reader";
import { idEnd } from "@/lib/delivery/text";
import { hashToken } from "@/lib/portal/sessions";
import { openUnitDetails, openUnitForStudent, unitDetailsShape } from "@/lib/portal/unit-access";
import { portalActivity } from "@/lib/portal/queries";
import { portalWorkspace } from "@/lib/portal/workspace";
import { proxy, config as proxyConfig } from "@/proxy";
import { NextRequest } from "next/server";
import { dumpEverything, makeWorld, PERSON, secretsOf, secretValues, sendRow, type World } from "../fixtures/delivery-world";

const HOST = "http://localhost:3000";
let w: World;
let db: Database;
let unit: string, sendId: string, token: string, sale: string;
let logged: unknown[] = [];

const send = async (n: string, student: "sam" | "kim" = "sam") => {
  const slotId = await w.unit(n, sale);
  const r = await distributeUnit(db, { reader: liveReader, sender: discordNoticeSender(db) }, w.ana, { slotId, channelId: w.tickets[student], idEnd: idEnd(PERSON[student]), requestKey: `request-${n}`, severalOk: true });
  if (!r.ok) throw new Error(r.error);
  return { slotId, id: r.id, token: /\/claim\/([A-Za-z0-9_-]{43})/.exec(JSON.stringify(w.discord.sent.at(-1)!.body))![1] };
};
const keep = (res: NextResponse | Response) => {
  for (const c of (res as NextResponse).cookies?.getAll?.() ?? []) if (c.value) h.jar.set(c.name, c.value); else h.jar.delete(c.name);
  return res;
};
const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) => new Request(`${HOST}${path}`, { method: "POST", body, headers: { origin: HOST, host: "localhost:3000", ...headers } });
const start = async (t = token) => keep(await startRoute(post("/api/claim/start", new URLSearchParams({ token: t }))));
/** The whole Discord round trip for one person. */
const signIn = async (who: string, t = token) => {
  const state = new URL((await start(t)).headers.get("location")!).searchParams.get("state");
  w.discord.codes.set(`code-${who}`, who);
  return keep(await callback(new Request(`${HOST}/api/claim/callback?code=code-${who}&state=${state}`)));
};
const open = async (t = token) => (await openRoute(post("/api/claim/open", JSON.stringify({ token: t })))).json() as Promise<OpenResult>;
const page = async (t = token) => renderToStaticMarkup(await ClaimPage({ params: Promise.resolve({ token: t }), searchParams: Promise.resolve({}) }));
const shows = (html: string, state: ClaimState) => html.includes(CLAIM_TEXT[state].title.replace(/'/g, "&#x27;"));

beforeEach(async () => {
  process.env.CREDENTIAL_KEY_V1 = randomBytes(32).toString("base64");
  w = await makeWorld();
  db = h.db = w.db;
  h.jar.clear();
  h.session = null;
  Object.assign(env, { PARTNER_PORTAL: "on", UNIT_CLAIMS: "on", PARTNER_DISTRIBUTION: "on", TICKET_COMPARISON: "on", CRON_SECRET: "made-up-cron-secret", DISCORD_CLIENT_ID: "made-up-client", DISCORD_CLIENT_SECRET: "made-up-client-secret", APP_URL: HOST });
  for (const k of ["comparison", "claims", "distribution"] as const) await setDeliverySwitch(db, k, true, w.admin);
  vi.stubGlobal("fetch", w.discord.fetch);
  logged = [];
  for (const k of ["log", "info", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation((...a) => void logged.push(...a));
  sale = await w.order(w.orgA);
  ({ slotId: unit, id: sendId, token } = await send("one"));
}, 60_000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the right student", () => {
  test("signs in, opens once, and that is what makes it distributed", async () => {
    expect(shows(await page(), "signin")).toBe(true);
    const to = new URL((await start()).headers.get("location")!);
    expect(to.host).toBe("discord.com");
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ scope: "identify", redirect_uri: `${HOST}/api/claim/callback`, response_type: "code" });
    expect((await signIn(PERSON.sam)).headers.get("location")).toBe(`${HOST}/claim/${token}`);
    // Signing in and looking claims nothing.
    expect(shows(await page(), "ready")).toBe(true);
    expect(await sendRow(db, sendId)).toMatchObject({ state: "notified", claimedAt: null });

    const res = await openRoute(post("/api/claim/open", JSON.stringify({ token })));
    expect(res.headers.get("cache-control")).toContain("no-store");
    const r = (await res.json()) as OpenResult;
    const v = secretsOf("one");
    expect(r.ok && r.first).toBe(true);
    expect(r.ok && r.fields.map((f) => f.value)).toEqual([v.username, v.contact, v.accountPassword, v.codeAccess]);
    expect(JSON.stringify(r)).not.toMatch(/warranty|WS-SAMPLE|30000|Sample Account/i);

    const d = await sendRow(db, sendId);
    expect(d).toMatchObject({ state: "claimed", claimedDiscordId: PERSON.sam, claimedName: "Sam Sample", channelId: w.tickets.sam, slotId: unit, createdByMemberId: w.ana.memberId });
    expect(d.accessEndsAt!.getTime() - d.claimedAt!.getTime()).toBe(REACCESS_WINDOW_MS);
    const ws = await portalWorkspace(db, w.ana);
    expect(ws.units[0]).toMatchObject({ status: "distributed", delivery: { state: "claimed" } });
    expect(ws.units[0].distributedAt?.getTime()).toBe(d.claimedAt!.getTime());
    expect(ws.summary).toMatchObject({ distributed: 1, notified: 0 });
    const act = await portalActivity(db, w.ana);
    expect(act[0]).toMatchObject({ actor: "Student", what: "Opened the unit for the first time" });
  });

  test("double click and two tabs: one claim, the second is an opening again", async () => {
    await signIn(PERSON.sam);
    const [a, b] = await Promise.all([open(), open()]);
    expect([a, b].map((r) => r.ok && r.first).sort()).toEqual([false, true]);
    const acts = (await db.select().from(s.portalAuditEvents)).map((e) => e.action).filter((x) => x.startsWith("unit.claim"));
    expect(acts.sort()).toEqual(["unit.claim_reopened", "unit.claimed"]);
    expect(shows(await page(), "claimed")).toBe(true);
  });

  test("opening settles a notice whose answer was lost", async () => {
    w.discord.afterPost = () => {
      throw new TypeError("fetch failed");
    };
    const two = await send("two");
    w.discord.afterPost = null;
    expect((await sendRow(db, two.id)).state).toBe("notifying");
    await signIn(PERSON.sam, two.token);
    expect(await open(two.token)).toMatchObject({ ok: true, first: true });
    expect((await sendRow(db, two.id)).state).toBe("claimed");
  });

  test("a closed or hidden ticket does not stop a valid claim", async () => {
    w.discord.channels.delete(w.tickets.sam);
    await signIn(PERSON.sam);
    expect(await open()).toMatchObject({ ok: true });
  });
});

describe("everyone else", () => {
  test("another account sees only that, and nothing is used up", async () => {
    await signIn(PERSON.kim);
    const html = await page();
    expect(shows(html, "wrong")).toBe(true);
    expect(html).not.toMatch(/Sam Sample|ticket-sam|0501/);
    expect(await open()).toEqual({ ok: false, state: "wrong" });
    expect(await sendRow(db, sendId)).toMatchObject({ state: "notified", claimedAt: null });
    // The database refuses it too, with none of our code in front.
    await expect(db.update(s.unitDistributions).set({ state: "claimed", claimedAt: new Date(), claimedDiscordId: PERSON.kim, claimedName: "Kim", accessEndsAt: new Date() }).where(eq(s.unitDistributions.id, sendId))).rejects.toThrow();
  });

  test("the only function that decrypts checks the person itself, before and after the claim", async () => {
    const as = async (id: string) => openUnitForStudent(db, { noticeTokenHash: hashToken(token), sessionTokenHash: hashToken((await startClaimSession(db, token, { id, name: "Someone" }))!.sessionToken) });
    expect(await as(PERSON.kim)).toEqual({ ok: false, reason: "wrong" });
    expect(await as(PERSON.sam)).toMatchObject({ ok: true, first: true });
    expect(await as(PERSON.kim)).toEqual({ ok: false, reason: "wrong" });
  });

  test("not signed in, a made-up session, and a sign-in for another unit", async () => {
    expect(await open()).toEqual({ ok: false, state: "signin" });
    h.jar.set("acc_claim", randomBytes(32).toString("base64url"));
    expect(await open()).toEqual({ ok: false, state: "signin" });
    const two = await send("two");
    await signIn(PERSON.sam, two.token);
    expect(await open()).toEqual({ ok: false, state: "signin" });
    expect((await open(two.token)).ok).toBe(true);
  });

  test("left the server: a page that says how to come back, and coming back works", async () => {
    await signIn(PERSON.sam);
    w.discord.people.get(PERSON.sam)!.inServer = false;
    expect(shows(await page(), "left")).toBe(true);
    expect(await open()).toEqual({ ok: false, state: "left" });
    w.discord.people.get(PERSON.sam)!.inServer = true;
    expect((await open()).ok).toBe(true);
  });

  test("Discord can't say whether they are in the server: not opened, not used up", async () => {
    await signIn(PERSON.sam);
    w.discord.intercept = (_, p) => (p.includes("/members/") ? new Response("{}", { status: 503 }) : null);
    expect(await open()).toEqual({ ok: false, state: "busy" });
    w.discord.intercept = null;
    expect(await open()).toMatchObject({ ok: true, first: true });
  });

  test("a link that is cut short, made up or old leads to a clear page", async () => {
    for (const bad of ["x", token.slice(0, -1), randomBytes(32).toString("base64url"), "<script>"]) {
      expect(shows(await page(bad), "invalid"), bad).toBe(true);
      expect(await open(bad)).toEqual({ ok: false, state: "invalid" });
    }
  });
});

describe("the sign-in itself", () => {
  test("a state that is missing, altered, reused or from another browser starts nothing", async () => {
    w.discord.codes.set("code-x", PERSON.sam);
    const sessions = async () => (await db.select().from(s.unitClaimSessions)).length;
    const cb = async (q: string) => keep(await callback(new Request(`${HOST}/api/claim/callback?${q}`))).headers.get("location");
    expect(await cb("code=code-x&state=anything")).toBe(`${HOST}/claim/again`);
    const state = new URL((await start()).headers.get("location")!).searchParams.get("state")!;
    expect(await cb(`code=code-x&state=${randomBytes(32).toString("base64url")}`)).toBe(`${HOST}/claim/again`);
    // The first try used the state up, right or wrong.
    expect(await cb(`code=code-x&state=${state}`)).toBe(`${HOST}/claim/again`);
    expect(await sessions()).toBe(0);
  });

  test("cancelled or refused by Discord goes back to the page", async () => {
    const state = async () => new URL((await start()).headers.get("location")!).searchParams.get("state");
    expect(keep(await callback(new Request(`${HOST}/api/claim/callback?error=access_denied&state=${await state()}`))).headers.get("location")).toBe(`${HOST}/claim/${token}?signin=cancelled`);
    expect(keep(await callback(new Request(`${HOST}/api/claim/callback?code=unknown&state=${await state()}`))).headers.get("location")).toBe(`${HOST}/claim/${token}?signin=failed`);
  });

  test("posts from another site are refused, and Discord access is handed back at once", async () => {
    for (const origin of ["https://evil.example.test", "null", ""]) {
      expect((await startRoute(post("/api/claim/start", new URLSearchParams({ token }), { origin }))).status).toBe(403);
      expect((await openRoute(post("/api/claim/open", JSON.stringify({ token }), { origin }))).status).toBe(403);
    }
    await signIn(PERSON.sam);
    expect(w.discord.requests).toContain("POST /oauth2/token/revoke");
    const dump = await dumpEverything(db);
    expect(dump).not.toContain("access-");
    expect(dump).not.toContain(h.jar.get("acc_claim"));
  });

  test("a sign-in lasts 30 minutes, to the moment", async () => {
    const now = new Date();
    const session = (await startClaimSession(db, token, { id: PERSON.sam, name: "Sam Sample" }, now))!;
    const at = (ms: number) => () => new Date(now.getTime() + ms);
    expect(await openClaim(db, liveReader, token, session.sessionToken, at(CLAIM_SESSION_MS))).toEqual({ ok: false, state: "signin" });
    expect(await openClaim(db, liveReader, token, session.sessionToken, at(CLAIM_SESSION_MS - 1))).toMatchObject({ ok: true });
  });

  test("Discord's own ?code= never becomes an affiliate code, and claim pages are not counted as visits", () => {
    const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`);
    expect(matcher.test("/api/claim/callback")).toBe(false);
    expect(matcher.test(`/claim/${token}`)).toBe(true);
    const res = proxy(new NextRequest(`${HOST}/claim/${token}`, { headers: { "sec-fetch-dest": "document" } }));
    expect(res.cookies.getAll()).toEqual([]);
    const shop = proxy(new NextRequest(`${HOST}/accounts?code=SAMPLE`, { headers: { "sec-fetch-dest": "document" } }));
    expect(shop.cookies.getAll().map((c) => c.value)).toContain("SAMPLE");
  });
});

describe("time, to the moment", () => {
  const signedInAt = async (now: Date) => (await startClaimSession(db, token, { id: PERSON.sam, name: "Sam Sample" }, now))!.sessionToken;

  test("72 hours to open it the first time", async () => {
    const { expiresAt, notifiedAt } = await sendRow(db, sendId);
    expect(expiresAt.getTime() - notifiedAt!.getTime()).toBe(CLAIM_WINDOW_MS);
    const last = new Date(expiresAt.getTime() - 1);
    const session = await signedInAt(new Date(expiresAt.getTime() - 60_000));
    expect((await claimView(db, liveReader, token, session, expiresAt)).state).toBe("expired");
    expect(await openClaim(db, liveReader, token, session, () => expiresAt)).toEqual({ ok: false, state: "expired" });
    expect((await claimView(db, liveReader, token, session, last)).state).toBe("ready");
    expect(await openClaim(db, liveReader, token, session, () => last)).toMatchObject({ ok: true, first: true });
  });

  test("then 24 hours to open it again, even past the 72", async () => {
    const { expiresAt } = await sendRow(db, sendId);
    const claimed = new Date(expiresAt.getTime() - 1000);
    await openClaim(db, liveReader, token, await signedInAt(claimed), () => claimed);
    const end = claimed.getTime() + REACCESS_WINDOW_MS;
    const session = await signedInAt(new Date(end - 60_000));
    expect(await openClaim(db, liveReader, token, session, () => new Date(end - 1))).toMatchObject({ ok: true, first: false, accessEndsAt: new Date(end).toISOString() });
    expect(await openClaim(db, liveReader, token, session, () => new Date(end))).toEqual({ ok: false, state: "closed" });
    expect((await claimView(db, liveReader, token, session, new Date(end))).state).toBe("closed");
  });

  test("a limit on openings in an hour", async () => {
    await signIn(PERSON.sam);
    await db.insert(s.portalAuditEvents).values(Array.from({ length: CLAIM_OPENS_PER_HOUR - 1 }, () => ({ partnerId: w.orgA, actorKind: "system", action: "unit.claim_reopened", entityType: "unit", entityId: unit })));
    expect((await open()).ok).toBe(true);
    expect(await open()).toEqual({ ok: false, state: "limit" });
  });
});

describe("stopped before or after", () => {
  test("revoked, not paid any more, not handed over, suspended, another account put in: refused and not claimed", async () => {
    await signIn(PERSON.sam);
    const tries: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["payment", () => db.update(s.bulkSales).set({ paymentStatus: "payment_review" }), () => db.update(s.bulkSales).set({ paymentStatus: "paid" })],
      ["handover", () => db.update(s.accountSlots).set({ deliveredAt: null }), () => db.update(s.accountSlots).set({ deliveredAt: new Date() })],
      ["suspended", () => db.update(s.partners).set({ status: "suspended" }), () => db.update(s.partners).set({ status: "approved" })],
      ["portal closed", () => db.update(s.partners).set({ portalEnabledAt: null }), () => db.update(s.partners).set({ portalEnabledAt: new Date() })],
      ["another account", async () => db.update(s.accountSlots).set({ stockAccountId: await w.stock("swapped") }).where(eq(s.accountSlots.id, unit)), () => db.update(s.accountSlots).set({ stockAccountId: "stock-one" }).where(eq(s.accountSlots.id, unit))],
      ["key", () => db.update(s.stockAccounts).set({ keyVersion: 9 }), () => db.update(s.stockAccounts).set({ keyVersion: 1 })],
    ];
    for (const [name, off, on] of tries) {
      await off();
      expect(await open(), name).toEqual({ ok: false, state: "unavailable" });
      await on();
    }
    expect(await sendRow(db, sendId)).toMatchObject({ state: "notified", claimedAt: null });
    await revokeSend(db, sendId, { viewer: w.ben });
    expect(shows(await page(), "ended")).toBe(true);
    expect(await open()).toEqual({ ok: false, state: "ended" });
  });

  test("revoked or replaced between the page's check and the opening: the last check wins", async () => {
    await signIn(PERSON.sam);
    const session = hashToken(h.jar.get("acc_claim")!);
    w.discord.intercept = async (_, p) => {
      if (p.includes("/members/")) await revokeSend(db, sendId, { viewer: w.ben });
      return null;
    };
    expect(await open()).toEqual({ ok: false, state: "ended" });
    w.discord.intercept = null;
    const two = await send("two");
    await signIn(PERSON.sam, two.token);
    w.discord.intercept = async (_, p) => {
      if (p.includes("/members/")) {
        w.discord.intercept = null;
        await w.unit("two-new", sale, { replacesSlotId: two.slotId, deliveredAt: null });
      }
      return null;
    };
    expect(await open(two.token)).toEqual({ ok: false, state: "unavailable" });
    expect(await openUnitForStudent(db, { noticeTokenHash: hashToken(token), sessionTokenHash: session })).toEqual({ ok: false, reason: "ended" });
  });

  test("revoked after it was opened: no more openings, and it can never go to someone else", async () => {
    await signIn(PERSON.sam);
    await open();
    expect(await revokeSend(db, sendId, { adminUserId: w.admin })).toEqual({ ok: true });
    expect(await open()).toEqual({ ok: false, state: "ended" });
    const again = { slotId: unit, channelId: w.tickets.kim, idEnd: idEnd(PERSON.kim), requestKey: "request-again" };
    expect(await distributeUnit(db, { reader: liveReader, sender: discordNoticeSender(db) }, w.ana, again)).toMatchObject({ ok: false });
    const d = await sendRow(db, sendId);
    await expect(db.insert(s.unitDistributions).values({ ...d, id: "again", state: "notified", requestKey: "again", noticeTokenHash: "again", noticeMessageId: "again", claimedAt: null, claimedDiscordId: null, claimedName: null, accessEndsAt: null })).rejects.toThrow();
    // History stays: it was distributed.
    expect((await portalWorkspace(db, w.ana)).units[0].status).toBe("distributed");
  });

  test("the partner's own access stops with the claim, not with the notice", async () => {
    expect((await openUnitDetails(db, w.ana, unit)).ok).toBe(true);
    await signIn(PERSON.sam);
    await open();
    expect(await openUnitDetails(db, w.ana, unit)).toMatchObject({ ok: false });
    expect(await unitDetailsShape(db, w.ben, unit)).toBeNull();
    h.jar.set("acc_portal", w.tokens.Ana);
    expect(await portalOpenUnit(unit)).toMatchObject({ ok: false });
  });
});

describe("switches", () => {
  const missing = async (p: Promise<unknown>) => expect(p).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  const everythingClosed = async () => {
    await missing(page());
    expect((await start()).status).toBe(404);
    expect((await callback(new Request(`${HOST}/api/claim/callback`))).status).toBe(404);
    expect((await openRoute(post("/api/claim/open", "{}"))).status).toBe(404);
  };

  test("a new database has every switch off; the environment alone or the database alone is not enough", async () => {
    await db.delete(s.deliverySwitches);
    await everythingClosed();
    await db.insert(s.deliverySwitches).values({ key: "claims" });
    await everythingClosed();
    await setDeliverySwitch(db, "claims", true, w.admin);
    expect(shows(await page(), "signin")).toBe(true);
    for (const v of ["", "true", "1", "ON", "off"]) {
      env.UNIT_CLAIMS = v;
      await everythingClosed();
      expect(await setDeliverySwitch(db, "claims", true, w.admin)).toMatchObject({ ok: false });
    }
  });

  test("the partner's action needs the portal, its own switch and the claim page", async () => {
    h.jar.set("acc_portal", w.tokens.Ana);
    const distributePage = () => DistributePage({ params: Promise.resolve({ slotId: unit }) });
    const refused = async () => {
      await missing(distributePage());
      expect(await portalFindTickets({ slotId: unit })).toMatchObject({ ok: false });
      expect(await portalDistribute({ slotId: unit, channelId: w.tickets.sam, idEnd: "0501", requestKey: "request-off" })).toMatchObject({ ok: false });
      expect(await portalStopSend(sendId)).toMatchObject({ ok: false });
    };
    await distributePage();
    for (const key of ["distribution", "claims"] as const) {
      await setDeliverySwitch(db, key, false, w.admin);
      await refused();
      await setDeliverySwitch(db, key, true, w.admin);
    }
    env.PARTNER_PORTAL = "";
    await refused();
    env.PARTNER_PORTAL = "on";
    h.jar.delete("acc_portal");
    expect(await portalFindTickets({ slotId: unit })).toMatchObject({ ok: false, error: "Please sign in again." });
    expect((await sendRow(db, sendId)).state).toBe("notified");
  });

  test("the portal's own page shows nothing new while distribution is off", async () => {
    h.jar.set("acc_portal", w.tokens.Ana);
    await w.unit("waiting", sale);
    const home = async () => renderToStaticMarkup(await PortalHome());
    expect(await home()).toContain("/distribute");
    env.PARTNER_DISTRIBUTION = "";
    const off = await home();
    expect(off).toContain("Sample Academy");
    expect(off).not.toMatch(/\/distribute|Ready to distribute|>Distribute</);
  });

  test("the cron: the secret first, then its switch, then the run", async () => {
    const cron = (auth?: string) => cronRoute(new Request(`${HOST}/api/cron/tickets`, { headers: auth ? { authorization: auth } : {} }));
    env.TICKET_COMPARISON = "";
    expect((await cron()).status).toBe(401);
    expect((await cron("Bearer made-up-cron-secret")).status).toBe(404);
    env.TICKET_COMPARISON = "on";
    expect((await cron("Bearer wrong")).status).toBe(401);
    expect(await db.select().from(s.ticketComparisonRuns)).toHaveLength(0);
    const r = await cron("Bearer made-up-cron-secret");
    expect(await r.json()).toMatchObject({ counts: { checked: 3 }, sends: { failed: 0 } });
    env.CRON_SECRET = undefined;
    expect((await cron("Bearer undefined")).status).toBe(401);
    const schedule = await import("../../vercel.json");
    expect(JSON.stringify(schedule)).not.toContain("cron/tickets");
  });

  test("the Discord sign-in stays closed until it is set up", async () => {
    env.DISCORD_CLIENT_SECRET = undefined;
    expect((await start()).headers.get("location")).toBe(`${HOST}/claim/${token}?signin=failed`);
  });
});

test("after a whole delivery, no account value is in any table, log, notice, page or list", async () => {
  h.jar.set("acc_portal", w.tokens.Ana);
  await portalFindTickets({ slotId: unit });
  const pages = [await page()];
  await signIn(PERSON.kim);
  pages.push(await page());
  await open();
  await signIn(PERSON.sam);
  pages.push(await page());
  const r = await open();
  expect(r.ok).toBe(true);
  await open();
  pages.push(await page());
  pages.push(renderToStaticMarkup(await DistributePage({ params: Promise.resolve({ slotId: unit }) })));
  await revokeSend(db, sendId, { viewer: w.ana });
  pages.push(await page());
  // A second one whose account can't be read, so the failure path is searched too.
  const two = await send("two");
  await db.update(s.stockAccounts).set({ authTag: randomBytes(16) }).where(eq(s.stockAccounts.id, "stock-two"));
  await signIn(PERSON.sam, two.token);
  expect(await open(two.token)).toEqual({ ok: false, state: "unavailable" });

  const places = {
    tables: await dumpEverything(db),
    logs: logged.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : JSON.stringify(x))).join("\n"),
    notices: JSON.stringify(w.discord.sent),
    addresses: w.discord.requests.join("\n"),
    pages: pages.join("\n"),
    workspace: JSON.stringify([await portalWorkspace(db, w.ana), await portalActivity(db, w.ana)]),
  };
  expect(places.tables.length).toBeGreaterThan(5000);
  for (const [name, text] of Object.entries(places)) {
    for (const v of [...secretValues("one"), ...secretValues("two")]) expect(text.includes(v), `${name} holds an account value`).toBe(false);
    // The link's token is only in the notice itself and on the claim page the student is on.
    if (name !== "notices" && name !== "pages") expect(text.includes(token), `${name} holds the link`).toBe(false);
  }
});
