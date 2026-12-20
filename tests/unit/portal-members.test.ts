import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { count, eq, gt, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Every partner, member and email here is
// fictional. Nothing is emailed: the code sender is a recorder.
const h = vi.hoisted(() => {
  process.env.ADMIN_EMAILS = "pm-staff-unsigned@example.test";
  process.env.PARTNER_PORTAL = "on";
  process.env.PARTNER_PORTAL_EMAIL_CODES = "on";
  return {
    db: null as unknown as Database,
    session: null as null | { user: { id: string; role: string } },
    jar: new Map<string, { value: string; opts: Record<string, unknown> }>(),
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  };
});
const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
const { sentCodes } = vi.hoisted(() => ({ sentCodes: [] as { to: string; code: string }[] }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail, emailConfigured: () => false }));
vi.mock("@/lib/portal/email", () => ({
  sendPortalCode: async (to: string, code: string) => {
    sentCodes.push({ to, code });
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": h.ua }),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined),
    set: (name: string, value: string, opts: Record<string, unknown> = {}) => {
      if (opts.maxAge === 0) h.jar.delete(name);
      else h.jar.set(name, { value, opts });
    },
    delete: (name: string) => h.jar.delete(name),
  }),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { env } from "@/lib/env";
import { emailCodesAvailable, portalOn, PORTAL_IDLE_MS, PORTAL_SESSION_MS, PORTAL_TRUSTED_SESSION_MS } from "@/lib/portal/config";
import { addPartnerMember, setPartnerPortal, adminMemberList } from "@/lib/portal/members";
import { requestSignInCode, verifySignInCode } from "@/lib/portal/codes";
import { createPortalSession, hashToken, ownDevices, resolvePortalSession, revokeOwnSession, type PortalViewer } from "@/lib/portal/sessions";
import { portalActivity, portalTeam } from "@/lib/portal/queries";
import { portalCan } from "@/lib/portal/permissions";
import { deviceLabel } from "@/lib/portal/device";
import {
  addPartnerMemberAction,
  removePartnerMemberAction,
  revokeMemberSessionsAction,
  setPartnerPortalAction,
} from "@/actions/admin/portal";
import { portalRevokeDevice, portalSignInStep, portalSignOut } from "@/actions/portal";

let db: Database;
let adminId: string, customerId: string, coachUserId: string;
let orgA: string, orgB: string, suspendedOrg: string;
const COOKIE = "acc_portal";

const asAdmin = () => (h.session = { user: { id: adminId, role: "admin" } });
const asCustomer = () => (h.session = { user: { id: customerId, role: "customer" } });
const form = (v: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, x] of Object.entries(v)) fd.set(k, x);
  return fd;
};
const send = async (to: string, code: string) => {
  sentCodes.push({ to, code });
};
const lastCodeFor = (to: string) => [...sentCodes].reverse().find((c) => c.to === to)!.code;

async function addMember(partnerId: string, email: string, displayName: string) {
  const r = await addPartnerMember(db, { partnerId, email, displayName, confirmed: true, actorUserId: adminId });
  if (!r.ok) throw new Error(r.error);
  return r.memberId;
}

/** Sign a member in through the real code flow and return their cookie token. */
async function signIn(email: string, trusted = true, now = new Date()) {
  const req = await requestSignInCode(db, email, { send, now });
  expect(req.ok).toBe(true);
  const v = await verifySignInCode(db, { email, code: lastCodeFor(email), trusted, deviceLabel: "Safari on iPhone", now });
  if (!v.ok) throw new Error(v.error);
  return v.token;
}

async function snapshotBusinessTables() {
  const tables = [s.users, s.sessions, s.partners, s.orders, s.bulkSales, s.bulkPaymentLinks, s.commissions, s.payments, s.deliverables, s.stockAccounts, s.auditLogs];
  const out: number[] = [];
  for (const t of tables) out.push(Number(((await db.select({ n: count() }).from(t as typeof s.users)) as { n: number }[])[0].n));
  return out;
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "pm-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [c] = await db.insert(s.users).values({ email: "pm.customer@example.test" }).returning();
  customerId = c.id;
  const [coach] = await db.insert(s.users).values({ email: "pm.coach.login@example.test", role: "partner", passwordHash: "scrypt$00$00" }).returning();
  coachUserId = coach.id;
  const [pa] = await db.insert(s.partners).values({ userId: coach.id, businessName: "Pilot Coaching Group", status: "approved" }).returning();
  const [pb] = await db.insert(s.partners).values({ businessName: "Other Wholesale Org", status: "approved" }).returning();
  const [ps] = await db.insert(s.partners).values({ businessName: "Paused Org", status: "suspended" }).returning();
  orgA = pa.id;
  orgB = pb.id;
  suspendedOrg = ps.id;
}, 60_000);

afterAll(() => {
  env.PARTNER_PORTAL = "on";
});

const resetSwitches = () => {
  env.PARTNER_PORTAL = "on";
  env.PARTNER_PORTAL_EMAIL_CODES = "on";
  env.NODE_ENV = "test";
};
// Nested beforeAll hooks run before the outer beforeEach, so reset after each test too.
afterEach(resetSwitches);

beforeEach(() => {
  env.PARTNER_PORTAL = "on";
  env.PARTNER_PORTAL_EMAIL_CODES = "on";
  env.NODE_ENV = "test";
  h.jar.clear();
});

describe("switches", () => {
  test("portal and email codes are off unless exactly 'on'", () => {
    for (const v of ["", "true", "1", "ON", "yes", "false"]) {
      env.PARTNER_PORTAL = v;
      expect(portalOn(), v).toBe(false);
      expect(emailCodesAvailable(), v).toBe(false);
    }
    env.PARTNER_PORTAL = "on";
    env.PARTNER_PORTAL_EMAIL_CODES = "true";
    expect(emailCodesAvailable()).toBe(false);
  });

  test("in production, email codes need a portal-only sender; the shop's RESEND_API_KEY is not used", () => {
    env.NODE_ENV = "production";
    const saved = { k: env.PORTAL_RESEND_API_KEY, f: env.PORTAL_EMAIL_FROM, r: env.RESEND_API_KEY };
    env.RESEND_API_KEY = "re_shop_key_not_for_portal";
    env.PORTAL_RESEND_API_KEY = undefined;
    env.PORTAL_EMAIL_FROM = undefined;
    expect(emailCodesAvailable()).toBe(false);
    env.PORTAL_RESEND_API_KEY = "re_portal_test";
    expect(emailCodesAvailable()).toBe(false); // a from address is needed too
    env.PORTAL_EMAIL_FROM = "Portal <portal@example.test>";
    expect(emailCodesAvailable()).toBe(true);
    env.PORTAL_RESEND_API_KEY = saved.k;
    env.PORTAL_EMAIL_FROM = saved.f;
    env.RESEND_API_KEY = saved.r;
  });

  test("sign-in email uses the portal sender and adds reply-to only when set", async () => {
    const { portalCodeEmail } = await vi.importActual<typeof import("@/lib/portal/email")>("@/lib/portal/email");
    const saved = { f: env.PORTAL_EMAIL_FROM, r: env.PORTAL_EMAIL_REPLY_TO };
    env.PORTAL_EMAIL_FROM = "ACCSHOPP <orders@example.test>";
    env.PORTAL_EMAIL_REPLY_TO = undefined;
    const plain = portalCodeEmail("partner@example.test", "123456");
    expect(plain.from).toBe("ACCSHOPP <orders@example.test>");
    expect("replyTo" in plain).toBe(false);
    env.PORTAL_EMAIL_REPLY_TO = "support@example.test";
    expect(portalCodeEmail("partner@example.test", "123456")).toMatchObject({ replyTo: "support@example.test", to: "partner@example.test" });
    env.PORTAL_EMAIL_FROM = saved.f;
    env.PORTAL_EMAIL_REPLY_TO = saved.r;
  });
});

describe("owner manages members", () => {
  test("adds two independent members to one organization, refuses bad input, sends nothing", async () => {
    const before = await snapshotBusinessTables();
    const bad = [
      { email: "not-an-email", displayName: "Ana Lane", confirmed: true },
      { email: "ana@example.test", displayName: "A", confirmed: true },
      { email: "ana@example.test", displayName: "Ana Lane", confirmed: false },
      { email: "pm-staff-unsigned@example.test", displayName: "Staff", confirmed: true },
      { email: "PM-Admin@Example.test", displayName: "Staff", confirmed: true },
    ];
    for (const b of bad) {
      const r = await addPartnerMember(db, { partnerId: orgA, ...b, actorUserId: adminId });
      expect(r.ok, JSON.stringify(b)).toBe(false);
    }
    const suspended = await addPartnerMember(db, { partnerId: suspendedOrg, email: "x@example.test", displayName: "Xavier", confirmed: true, actorUserId: adminId });
    expect(suspended.ok).toBe(false);

    await addMember(orgA, "  Ana.Lane@Example.TEST ", "Ana Lane");
    await addMember(orgA, "ben.ortiz@example.test", "Ben Ortiz");
    const dupSame = await addPartnerMember(db, { partnerId: orgA, email: "ana.lane@example.test", displayName: "Ana again", confirmed: true, actorUserId: adminId });
    expect(dupSame).toEqual({ ok: false, error: "That person is already a member of this partner." });
    const dupOther = await addPartnerMember(db, { partnerId: orgB, email: "ana.lane@example.test", displayName: "Ana", confirmed: true, actorUserId: adminId });
    expect(dupOther.ok).toBe(false);
    await addMember(orgB, "cara.diaz@example.test", "Cara Diaz");

    const members = await db.select().from(s.partnerMembers).where(eq(s.partnerMembers.partnerId, orgA));
    expect(members.map((m) => m.email).sort()).toEqual(["ana.lane@example.test", "ben.ortiz@example.test"]);
    expect(members.every((m) => m.role === "member" && m.status === "active")).toBe(true);
    // Members are their own identity: no user, no Auth.js session, no email.
    expect(await snapshotBusinessTables()).toEqual(before);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sentCodes).toHaveLength(0);

    const audits = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "member.added"));
    expect(audits).toHaveLength(3);
    expect(audits.every((a) => a.actorKind === "admin" && a.actorUserId === adminId)).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("@");
  });

  test("only an admin can use the member actions, and only while the portal is on", async () => {
    h.session = null;
    await expect(addPartnerMemberAction(form({ partnerId: orgA, email: "z@example.test", displayName: "Zed", confirmed: "on" }))).rejects.toThrow();
    asCustomer();
    await expect(addPartnerMemberAction(form({ partnerId: orgA, email: "z@example.test", displayName: "Zed", confirmed: "on" }))).rejects.toThrow();
    await expect(setPartnerPortalAction(orgA, true)).rejects.toThrow();
    // A partner's own login (the shared coach password) is not staff either.
    h.session = { user: { id: coachUserId, role: "partner" } };
    await expect(removePartnerMemberAction(orgA, "x")).rejects.toThrow();
    asAdmin();
    env.PARTNER_PORTAL = "";
    expect(await addPartnerMemberAction(form({ partnerId: orgA, email: "z@example.test", displayName: "Zed", confirmed: "on" }))).toEqual({ ok: false, error: "The partner portal is switched off." });
    expect(await setPartnerPortalAction(orgA, true)).toMatchObject({ ok: false });
    expect(await revokeMemberSessionsAction(orgA, "x")).toMatchObject({ ok: false });
    expect(await db.select().from(s.partnerMembers).where(eq(s.partnerMembers.email, "z@example.test"))).toHaveLength(0);
    env.PARTNER_PORTAL = "on";
    const r = await setPartnerPortalAction(orgA, true);
    expect(r).toEqual({ ok: true });
    expect(await setPartnerPortalAction(orgA, true)).toMatchObject({ ok: false });
    expect((await db.select().from(s.partners).where(eq(s.partners.id, orgA)))[0].portalEnabledAt).not.toBeNull();
    // Admin actions also land in the shop's own audit log.
    const shopAudit = await db.select().from(s.auditLogs).where(eq(s.auditLogs.action, "partner.portal_opened"));
    expect(shopAudit).toHaveLength(1);
  });
});

describe("sign-in codes", () => {
  test("an unknown email, a closed portal or a removed member gets the same answer and nothing is stored or sent", async () => {
    const codesBefore = Number((await db.select({ n: count() }).from(s.portalSignInCodes))[0].n);
    const sentBefore = sentCodes.length;
    const known = await requestSignInCode(db, "nobody@example.test", { send });
    // Org B's portal is still closed, so its member gets nothing.
    const closed = await requestSignInCode(db, "cara.diaz@example.test", { send });
    expect(known).toEqual(closed);
    expect(known.ok).toBe(true);
    expect(Number((await db.select({ n: count() }).from(s.portalSignInCodes))[0].n)).toBe(codesBefore);
    expect(sentCodes.length).toBe(sentBefore);
  });

  test("a code is stored only as a hash, works once, and replaces the one before it", async () => {
    const now = new Date();
    await requestSignInCode(db, "ana.lane@example.test", { send, now });
    const first = lastCodeFor("ana.lane@example.test");
    await requestSignInCode(db, "ana.lane@example.test", { send, now: new Date(now.getTime() + 1000) });
    const second = lastCodeFor("ana.lane@example.test");
    const rows = await db.select().from(s.portalSignInCodes);
    expect(JSON.stringify(rows)).not.toContain(second);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.codeHash))).toBe(true);
    if (first !== second) {
      const old = await verifySignInCode(db, { email: "ana.lane@example.test", code: first, trusted: true, deviceLabel: "x", now: new Date(now.getTime() + 2000) });
      expect(old.ok).toBe(false);
    }
    const ok = await verifySignInCode(db, { email: "ana.lane@example.test", code: second, trusted: true, deviceLabel: "Safari on iPhone", now: new Date(now.getTime() + 3000) });
    expect(ok.ok).toBe(true);
    const again = await verifySignInCode(db, { email: "ana.lane@example.test", code: second, trusted: true, deviceLabel: "x", now: new Date(now.getTime() + 4000) });
    expect(again.ok).toBe(false);
  });

  test("wrong, expired and over-the-limit codes are refused; five tries per code", async () => {
    const t0 = new Date(Date.now() + 10 * 60_000);
    await requestSignInCode(db, "ben.ortiz@example.test", { send, now: t0 });
    const code = lastCodeFor("ben.ortiz@example.test");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const r = await verifySignInCode(db, { email: "ben.ortiz@example.test", code: wrong, trusted: false, deviceLabel: "x", now: t0 });
      expect(r.ok).toBe(false);
    }
    const locked = await verifySignInCode(db, { email: "ben.ortiz@example.test", code, trusted: false, deviceLabel: "x", now: t0 });
    expect(locked.ok).toBe(false);
    const benId = (await db.select().from(s.partnerMembers).where(eq(s.partnerMembers.email, "ben.ortiz@example.test")))[0].id;
    const wrongRows = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "signin.code_wrong"));
    expect(wrongRows.filter((r) => r.entityId === benId).length).toBe(5);

    const t1 = new Date(t0.getTime() + 60_000);
    await requestSignInCode(db, "ben.ortiz@example.test", { send, now: t1 });
    const late = await verifySignInCode(db, { email: "ben.ortiz@example.test", code: lastCodeFor("ben.ortiz@example.test"), trusted: false, deviceLabel: "x", now: new Date(t1.getTime() + 10 * 60_000 + 1) });
    expect(late.ok).toBe(false);
    for (const junk of ["", "12345", "1234567", "abcdef", null]) {
      expect((await verifySignInCode(db, { email: "ben.ortiz@example.test", code: junk, trusted: false, deviceLabel: "x", now: t1 })).ok).toBe(false);
    }
  });

  test("at most five codes per member per hour", async () => {
    const t = new Date(Date.now() + 3 * 60 * 60_000);
    const before = sentCodes.filter((c) => c.to === "ben.ortiz@example.test").length;
    for (let i = 0; i < 7; i++) await requestSignInCode(db, "ben.ortiz@example.test", { send, now: new Date(t.getTime() + i * 1000) });
    expect(sentCodes.filter((c) => c.to === "ben.ortiz@example.test").length - before).toBe(5);
    expect((await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "signin.code_throttled"))).length).toBe(2);
  });

  test("the same correct code sent twice at once makes exactly one session", async () => {
    const t = new Date(Date.now() + 6 * 60 * 60_000);
    await requestSignInCode(db, "ana.lane@example.test", { send, now: t });
    const code = lastCodeFor("ana.lane@example.test");
    const before = Number((await db.select({ n: count() }).from(s.portalSessions))[0].n);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => verifySignInCode(db, { email: "ana.lane@example.test", code, trusted: true, deviceLabel: "x", now: t })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(Number((await db.select({ n: count() }).from(s.portalSessions))[0].n)).toBe(before + 1);
  });

  test("with the switch off, or in production with no portal sender, nothing is stored, sent or printed", async () => {
    const log = vi.spyOn(console, "log");
    const before = Number((await db.select({ n: count() }).from(s.portalSignInCodes))[0].n);
    const sent = sentCodes.length;
    env.PARTNER_PORTAL_EMAIL_CODES = "";
    expect(await requestSignInCode(db, "ana.lane@example.test", { send })).toEqual({ ok: false, error: "Email sign-in is not available yet." });
    env.PARTNER_PORTAL_EMAIL_CODES = "on";
    env.NODE_ENV = "production";
    expect((await requestSignInCode(db, "ana.lane@example.test", { send })).ok).toBe(false);
    expect((await verifySignInCode(db, { email: "ana.lane@example.test", code: "123456", trusted: true, deviceLabel: "x" })).ok).toBe(false);
    expect(Number((await db.select({ n: count() }).from(s.portalSignInCodes))[0].n)).toBe(before);
    expect(sentCodes.length).toBe(sent);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("sessions and isolation", () => {
  let anaToken: string, benToken: string, caraToken: string;
  let ana: PortalViewer, ben: PortalViewer, cara: PortalViewer;

  beforeAll(async () => {
    asAdmin();
    await setPartnerPortal(db, { partnerId: orgB, open: true, actorUserId: adminId });
    anaToken = await signIn("ana.lane@example.test");
    benToken = await signIn("ben.ortiz@example.test", false, new Date(Date.now() + 9 * 60 * 60_000));
    caraToken = await signIn("cara.diaz@example.test");
    ana = (await resolvePortalSession(db, anaToken))!;
    ben = (await resolvePortalSession(db, benToken, new Date(Date.now() + 9 * 60 * 60_000)))!;
    cara = (await resolvePortalSession(db, caraToken))!;
  });

  test("each session knows its own member and organization", () => {
    expect(ana.partnerId).toBe(orgA);
    expect(ben.partnerId).toBe(orgA);
    expect(cara.partnerId).toBe(orgB);
    expect(ana.memberId).not.toBe(ben.memberId);
    expect(portalCan(ana, "view_workspace") && portalCan(ben, "view_workspace")).toBe(true);
    expect(PORTAL_PERMISSIONS_EQUAL(ana, ben)).toBe(true);
    expect(portalCan({ role: "viewer" }, "view_workspace")).toBe(false);
  });

  test("the token is stored only as a hash, and is not an Auth.js session", async () => {
    const rows = await db.select().from(s.portalSessions);
    expect(JSON.stringify(rows)).not.toContain(anaToken);
    expect(rows.some((r) => r.tokenHash === hashToken(anaToken))).toBe(true);
    expect(await db.select().from(s.sessions).where(eq(s.sessions.sessionToken, anaToken))).toHaveLength(0);
  });

  test("an Auth.js session or the partner's shared password login cannot open the portal", async () => {
    await db.insert(s.sessions).values({ sessionToken: "authjs-coach-token", userId: coachUserId, expires: new Date(Date.now() + 86_400_000) });
    expect(await resolvePortalSession(db, "authjs-coach-token")).toBeNull();
    expect(await resolvePortalSession(db, "")).toBeNull();
    expect(await resolvePortalSession(db, undefined)).toBeNull();
    expect(await resolvePortalSession(db, "x".repeat(500))).toBeNull();
  });

  test("an organization sees only its own team and activity", async () => {
    const teamA = await portalTeam(db, ana);
    expect(teamA.map((m) => m.displayName).sort()).toEqual(["Ana Lane", "Ben Ortiz"]);
    expect(JSON.stringify(teamA)).not.toContain("@");
    expect((await portalTeam(db, cara)).map((m) => m.displayName)).toEqual(["Cara Diaz"]);
    const actA = await portalActivity(db, ana, 500);
    const actB = await portalActivity(db, cara, 500);
    const idsB = new Set(actB.map((a) => a.id));
    expect(actA.some((a) => idsB.has(a.id))).toBe(false);
    expect(JSON.stringify(actA)).not.toContain("Cara");
    const allA = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.partnerId, orgA));
    expect(actA.length).toBe(allA.length);
  });

  test("a member sees and signs out only their own devices", async () => {
    const devA = await ownDevices(db, ana);
    expect(devA.every((d) => d.current || d.id !== ben.sessionId)).toBe(true);
    expect(devA.map((d) => d.id)).not.toContain(cara.sessionId);
    // Not another org's device, and not a teammate's.
    expect(await revokeOwnSession(db, ana, cara.sessionId, "revoked_by_member")).toBe(false);
    expect(await revokeOwnSession(db, ana, ben.sessionId, "revoked_by_member")).toBe(false);
    expect(await resolvePortalSession(db, caraToken)).not.toBeNull();
  });

  test("expired, idle and revoked sessions are refused", async () => {
    const now = new Date();
    // Ben's device was not trusted: 12 hours.
    expect(await resolvePortalSession(db, benToken, new Date(Date.now() + 9 * 60 * 60_000 + PORTAL_SESSION_MS + 1))).toBeNull();
    const extra = await db.transaction((tx) => createPortalSession(tx, { memberId: ana.memberId, partnerId: orgA, trusted: true, deviceLabel: "Chrome on Windows", method: "email_code", now }));
    expect(await resolvePortalSession(db, extra.token, new Date(now.getTime() + PORTAL_IDLE_MS - 60_000))).not.toBeNull();
    expect(await resolvePortalSession(db, extra.token, new Date(now.getTime() + PORTAL_TRUSTED_SESSION_MS + 1))).toBeNull();
    const idle = await db.transaction((tx) => createPortalSession(tx, { memberId: ana.memberId, partnerId: orgA, trusted: true, deviceLabel: "Firefox on Linux", method: "email_code", now }));
    expect(await resolvePortalSession(db, idle.token, new Date(now.getTime() + PORTAL_IDLE_MS + 60_000))).toBeNull();
    expect(await revokeOwnSession(db, ana, extra.sessionId, "revoked_by_member")).toBe(true);
    expect(await resolvePortalSession(db, extra.token)).toBeNull();
  });

  test("switching the portal off, closing it or suspending the partner shuts every session on the next request", async () => {
    env.PARTNER_PORTAL = "";
    expect(await resolvePortalSession(db, anaToken)).toBeNull();
    env.PARTNER_PORTAL = "on";
    expect(await resolvePortalSession(db, anaToken)).not.toBeNull();

    await setPartnerPortal(db, { partnerId: orgB, open: false, actorUserId: adminId });
    expect(await resolvePortalSession(db, caraToken)).toBeNull();
    await setPartnerPortal(db, { partnerId: orgB, open: true, actorUserId: adminId });
    expect(await resolvePortalSession(db, caraToken)).not.toBeNull();

    await db.update(s.partners).set({ status: "suspended" }).where(eq(s.partners.id, orgB));
    expect(await resolvePortalSession(db, caraToken)).toBeNull();
    expect((await requestSignInCode(db, "cara.diaz@example.test", { send })).ok).toBe(true); // same answer
    await db.update(s.partners).set({ status: "approved" }).where(eq(s.partners.id, orgB));
    expect(await resolvePortalSession(db, caraToken)).not.toBeNull();
  });

  test("the owner signing a member out everywhere ends every device; removing a member ends access at once", async () => {
    const second = await signIn("cara.diaz@example.test");
    expect((await adminMemberList(db, orgB)).find((m) => m.id === cara.memberId)!.liveDevices).toBe(2);
    asAdmin();
    expect(await revokeMemberSessionsAction(orgB, cara.memberId)).toEqual({ ok: true });
    expect(await resolvePortalSession(db, caraToken)).toBeNull();
    expect(await resolvePortalSession(db, second)).toBeNull();
    expect((await adminMemberList(db, orgB)).find((m) => m.id === cara.memberId)!.liveDevices).toBe(0);

    const third = await signIn("cara.diaz@example.test");
    expect(await removePartnerMemberAction(orgB, cara.memberId)).toEqual({ ok: true });
    expect(await resolvePortalSession(db, third)).toBeNull();
    expect(await removePartnerMemberAction(orgB, cara.memberId)).toMatchObject({ ok: false });
    // A removed member's email gets the generic answer and no code.
    const sent = sentCodes.length;
    await requestSignInCode(db, "cara.diaz@example.test", { send });
    expect(sentCodes.length).toBe(sent);
    // The email can be approved again later, as a new membership.
    const again = await addPartnerMember(db, { partnerId: orgB, email: "cara.diaz@example.test", displayName: "Cara Diaz", confirmed: true, actorUserId: adminId });
    expect(again.ok).toBe(true);
    const removedAudit = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "member.removed"));
    expect(removedAudit[0].metadata).toEqual({ sessionsRevoked: 1 });
  });
});

describe("sign-in pages and actions with a real cookie", () => {
  // Earlier tests ran on simulated later clocks and left codes dated in the
  // future. These tests use the real clock, so close those first.
  beforeAll(async () => {
    await db.delete(s.portalSignInCodes).where(gt(s.portalSignInCodes.createdAt, new Date()));
    await db.update(s.portalSignInCodes).set({ consumedAt: new Date() }).where(isNull(s.portalSignInCodes.consumedAt));
  });

  test("code step, cookie flags, sign out and device revoke", async () => {
    const r1 = await portalSignInStep({ step: "email" }, form({ intent: "send", email: "Ana.Lane@example.test" }));
    expect(r1).toMatchObject({ step: "code", email: "ana.lane@example.test" });
    const code = lastCodeFor("ana.lane@example.test");
    const wrong = await portalSignInStep(r1, form({ intent: "verify", email: "ana.lane@example.test", code: code === "999999" ? "999998" : "999999", trusted: "on" }));
    expect(wrong).toMatchObject({ step: "code", error: expect.any(String) });
    expect(h.jar.has(COOKIE)).toBe(false);
    await expect(portalSignInStep(r1, form({ intent: "verify", email: "ana.lane@example.test", code, trusted: "on" }))).rejects.toThrow(/NEXT_REDIRECT/);
    const c = h.jar.get(COOKIE)!;
    expect(c.opts).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(c.opts.expires).toBeInstanceOf(Date);
    const viewer = (await resolvePortalSession(db, c.value))!;
    expect(viewer.displayName).toBe("Ana Lane");
    const row = (await db.select().from(s.portalSessions).where(eq(s.portalSessions.id, viewer.sessionId)))[0];
    expect(row.deviceLabel).toBe("Safari on iPhone");
    expect(row.trusted).toBe(true);

    expect(await portalRevokeDevice(viewer.sessionId)).toMatchObject({ ok: false });
    const otherDevice = await db.transaction((tx) => createPortalSession(tx, { memberId: viewer.memberId, partnerId: orgA, trusted: false, deviceLabel: "Chrome on Mac", method: "email_code", now: new Date() }));
    expect(await portalRevokeDevice(otherDevice.sessionId)).toEqual({ ok: true });
    expect(await resolvePortalSession(db, otherDevice.token)).toBeNull();

    await expect(portalSignOut()).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.jar.has(COOKIE)).toBe(false);
    expect(await resolvePortalSession(db, c.value)).toBeNull();
    // Signed out: actions refuse.
    expect(await portalRevokeDevice(otherDevice.sessionId)).toMatchObject({ ok: false });
  });

  test("an untrusted device gets a browser-session cookie with a 12 hour server limit", async () => {
    const r1 = await portalSignInStep({ step: "email" }, form({ intent: "send", email: "ben.ortiz@example.test" }));
    const code = lastCodeFor("ben.ortiz@example.test");
    await expect(portalSignInStep(r1, form({ intent: "verify", email: "ben.ortiz@example.test", code }))).rejects.toThrow(/NEXT_REDIRECT/);
    const c = h.jar.get(COOKIE)!;
    expect(c.opts.expires).toBeUndefined();
    const v = (await resolvePortalSession(db, c.value))!;
    const row = (await db.select().from(s.portalSessions).where(eq(s.portalSessions.id, v.sessionId)))[0];
    expect(row.trusted).toBe(false);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(PORTAL_SESSION_MS);
  });

  test("with the portal off, the sign-in action refuses", async () => {
    env.PARTNER_PORTAL = "";
    const r = await portalSignInStep({ step: "email" }, form({ intent: "send", email: "ana.lane@example.test" }));
    expect(r).toMatchObject({ step: "email", error: "Email sign-in is not available yet." });
  });
});

describe("audit trail", () => {
  test("every row names its actor, holds no email, code or token, and cannot be changed or deleted", async () => {
    const rows = await db.select().from(s.portalAuditEvents);
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows) {
      if (r.actorKind === "member") expect(r.actorMemberId).toBeTruthy();
      if (r.actorKind === "admin") expect(r.actorUserId).toBe(adminId);
    }
    const signIns = rows.filter((r) => r.action === "session.signed_in");
    expect(new Set(signIns.map((r) => r.actorMemberId)).size).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("@");
    for (const c of sentCodes) expect(text).not.toContain(`"${c.code}"`);
    await expect(db.update(s.portalAuditEvents).set({ action: "edited" })).rejects.toThrow();
    await expect(db.delete(s.portalAuditEvents)).rejects.toThrow();
    expect(await db.select({ n: count() }).from(s.portalAuditEvents)).toEqual([{ n: rows.length }]);
  });

  test("device labels are coarse", () => {
    expect(deviceLabel(h.ua)).toBe("Safari on iPhone");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("Edge on Windows");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceLabel(null)).toBe("Unknown device");
  });
});

function PORTAL_PERMISSIONS_EQUAL(a: PortalViewer, b: PortalViewer) {
  return a.role === b.role;
}
