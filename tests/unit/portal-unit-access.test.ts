import { randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { count, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Every organization, unit and value here is made up.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  return {
    db: null as unknown as Database,
    session: null as null | { user: { id: string; role: string } },
    jar: new Map<string, string>(),
  };
});
const { sendEmail, sendCode } = vi.hoisted(() => ({ sendEmail: vi.fn(), sendCode: vi.fn() }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail, emailConfigured: () => false }));
vi.mock("@/lib/portal/email", () => ({ sendPortalCode: sendCode }));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => h.jar.set(name, value),
  }),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { env } from "@/lib/env";
import { portalOpenUnit } from "@/actions/portal";
import { copyAllStockSecrets, revealStockSecret } from "@/actions/admin/inventory";
import { removePartnerMemberAction, setPartnerBrandAction, setPartnerPortalAction, addPartnerMemberAction } from "@/actions/admin/portal";
import { encryptCredential } from "@/lib/crypto/credentials";
import { buildStockPayload } from "@/lib/inventory/intake";
import { previewViewer, recordVerifiedHandover } from "@/lib/portal/handover";
import { createPortalSession, resolvePortalSession, type PortalViewer } from "@/lib/portal/sessions";
import { openUnitDetails, unitDetailsShape, UNIT_OPENS_PER_HOUR } from "@/lib/portal/unit-access";
import { portalActivity } from "@/lib/portal/queries";
import { portalWorkspace } from "@/lib/portal/workspace";

let db: Database;
let admin: string, customer: string, orgA: string, orgB: string, productId: string, supplierId: string;
let ana: PortalViewer, ben: PortalViewer, other: PortalViewer;
const token: Record<string, string> = {};
const slot: Record<string, string> = {};
const stockId: Record<string, string> = {};
const HANDOVER = new Date("2026-12-19T15:00:00Z");
const NO = { ok: false, error: "That unit's details aren't available." };

const madeUp = (n: string) => ({
  username: `made_up_user_${n}`,
  accountPassword: `Fake-Acct-${n}`,
  contact: `unit-${n}@example.test`,
  contactKind: "email" as const,
  codeMethod: "mailbox_password" as const,
  codeAccess: `Fake-Inbox-${n}`,
});
const valuesOf = (n: string) => {
  const v = madeUp(n);
  return [v.username, v.accountPassword, v.contact, v.codeAccess];
};

async function stock(n: string, over: Record<string, unknown> = {}) {
  const id = `stock-${n}`;
  await db.insert(s.stockAccounts).values({
    id,
    supplierId,
    productId,
    ...encryptCredential(buildStockPayload(madeUp(n)), id),
    reviewStatus: "approved",
    contactKind: "email",
    codeMethod: "mailbox_password",
    unitCostCents: 20000,
    used: true,
    ...over,
  });
  stockId[n] = id;
  return id;
}
async function order(partnerId: string, code: string, qty: number, status: string) {
  const [sale] = await db
    .insert(s.bulkSales)
    .values({ coachName: "Org", accounts: qty, revenueCents: qty * 30000, profitCents: 0, soldAt: HANDOVER, paymentStatus: status, createdAt: HANDOVER })
    .returning();
  await db.insert(s.bulkPaymentLinks).values({
    bulkSaleId: sale.id, orderCode: code, token: `tok-${code}`, partnerId, productId, quantity: qty, unitPriceCents: 30000,
    totalCents: qty * 30000, expiresAt: new Date("2027-01-30T00:00:00Z"), paidAt: status === "paid" ? HANDOVER : null, createdAt: HANDOVER,
  });
  return sale.id;
}
async function unit(name: string, bulkSaleId: string, position: number, v: Partial<typeof s.accountSlots.$inferInsert> = {}) {
  const [row] = await db.insert(s.accountSlots).values({ kind: "bulk", bulkSaleId, position, ...v }).returning();
  slot[name] = row.id;
}
async function member(partnerId: string, name: string): Promise<PortalViewer> {
  const [m] = await db.insert(s.partnerMembers).values({ partnerId, email: `${name}@example.test`, displayName: name }).returning();
  const t = await createPortalSession(db, { memberId: m.id, partnerId, trusted: true, deviceLabel: "Test", method: "email_code", now: new Date() });
  token[name] = t.token;
  return (await resolvePortalSession(db, t.token))!;
}
const as = (name: string | null) => {
  h.jar.clear();
  if (name) h.jar.set("acc_portal", token[name]);
};
const opens = async () => db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "unit.details_opened"));

beforeAll(async () => {
  process.env.CREDENTIAL_KEY_V1 = randomBytes(32).toString("base64");
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "ua-admin@example.test", role: "admin" }).returning();
  const [c] = await db.insert(s.users).values({ email: "ua-customer@example.test" }).returning();
  admin = a.id;
  customer = c.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "ua-p", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Sup", defaultCostCents: 20000 } as never).returning();
  supplierId = sup.id;
  const [oa] = await db.insert(s.partners).values({ businessName: "Pilot Org", status: "approved", portalEnabledAt: new Date() }).returning();
  const [ob] = await db.insert(s.partners).values({ businessName: "Other Org", status: "approved", portalEnabledAt: new Date() }).returning();
  orgA = oa.id;
  orgB = ob.id;
  ana = await member(orgA, "ana");
  ben = await member(orgA, "ben");
  other = await member(orgB, "other");

  const paid = await order(orgA, "WS-PAID", 5, "paid");
  const unpaid = await order(orgA, "WS-UNPAID", 1, "unpaid");
  const review = await order(orgA, "WS-REVIEW", 1, "payment_review");
  const paidB = await order(orgB, "WS-OTHER", 1, "paid");
  await unit("handed", paid, 1, { stockAccountId: await stock("handed"), deliveredAt: HANDOVER });
  await unit("held", paid, 2, { stockAccountId: await stock("held") });
  await unit("empty", paid, 3);
  await unit("original", paid, 4, { stockAccountId: await stock("original"), deliveredAt: HANDOVER });
  await unit("replacement", paid, 5, { stockAccountId: await stock("replacement"), deliveredAt: HANDOVER, replacesSlotId: slot.original });
  // Delivered but not paid can really exist ("Record a unit already delivered").
  await unit("unpaidDelivered", unpaid, 1, { stockAccountId: await stock("unpaidDelivered"), deliveredAt: HANDOVER });
  await unit("reviewDelivered", review, 1, { stockAccountId: await stock("reviewDelivered"), deliveredAt: HANDOVER });
  await unit("otherOrg", paidB, 1, { stockAccountId: await stock("otherOrg"), deliveredAt: HANDOVER });
}, 60_000);

beforeEach(async () => {
  env.PARTNER_PORTAL = "on";
  h.session = null;
  as(null);
  // The portal audit is append only (a database trigger). Lifted for the reset between tests only.
  await db.execute(sql`set session_replication_role = replica`);
  await db.delete(s.portalAuditEvents);
  await db.execute(sql`set session_replication_role = origin`);
  await db.delete(s.auditLogs);
});

describe("B: a member opens a handed-over unit", () => {
  test("both members of the organization can open it, each on record by name with field names only", async () => {
    for (const who of ["ana", "ben"]) {
      as(who);
      const r = await portalOpenUnit(slot.handed);
      expect(r.ok && r.fields.map((f) => f.value)).toEqual([madeUp("handed").username, madeUp("handed").contact, madeUp("handed").accountPassword, madeUp("handed").codeAccess]);
    }
    const rows = await opens();
    expect(rows.map((r) => r.actorMemberId).sort()).toEqual([ana.memberId, ben.memberId].sort());
    expect(rows.every((r) => r.entityId === slot.handed && r.partnerId === orgA)).toBe(true);
    const text = JSON.stringify(rows);
    for (const v of valuesOf("handed")) expect(text).not.toContain(v);
    expect(rows[0].metadata).toEqual({ fields: "username,contact,accountPassword,codeAccess" });
    const act = await portalActivity(db, ana);
    expect(act[0].what).toBe("Opened a unit's sign-in details");
  });

  test("not handed over, no stock, unpaid, under review, another organization and unknown all get the same answer, unlogged", async () => {
    as("ana");
    for (const k of ["held", "empty", "unpaidDelivered", "reviewDelivered", "otherOrg"]) {
      expect(await portalOpenUnit(slot[k]), k).toEqual(NO);
      expect(await unitDetailsShape(db, ana, slot[k]), k).toBeNull();
    }
    for (const bad of ["nope", "", stockId.handed, "x".repeat(200), null, { id: slot.handed }, [slot.handed]]) {
      expect(await portalOpenUnit(bad as string)).toEqual(NO);
    }
    as("other");
    expect(await portalOpenUnit(slot.handed)).toEqual(NO);
    expect((await portalOpenUnit(slot.otherOrg)).ok).toBe(true);
    expect(await opens()).toHaveLength(1);
  });

  test("a replaced unit closes and its replacement opens", async () => {
    as("ana");
    expect(await portalOpenUnit(slot.original)).toEqual(NO);
    expect((await portalOpenUnit(slot.replacement)).ok).toBe(true);
  });

  test("a forged viewer (another organization's id on a real member) is refused by the database query", async () => {
    expect(await openUnitDetails(db, { ...other, partnerId: orgA }, slot.handed)).toEqual(NO);
    expect(await openUnitDetails(db, { ...ana, memberId: other.memberId }, slot.handed)).toEqual(NO);
  });

  test("signed out, portal off, closed for the organization or suspended: refused", async () => {
    const again = { ok: false, error: "Please sign in again." };
    expect(await portalOpenUnit(slot.handed)).toEqual(again);
    as("ana");
    env.PARTNER_PORTAL = "";
    expect(await portalOpenUnit(slot.handed)).toEqual(again);
    env.PARTNER_PORTAL = "on";
    await db.update(s.partners).set({ portalEnabledAt: null }).where(eq(s.partners.id, orgA));
    expect(await portalOpenUnit(slot.handed)).toEqual(again);
    expect(await openUnitDetails(db, ana, slot.handed)).toEqual(NO);
    await db.update(s.partners).set({ portalEnabledAt: new Date(), status: "suspended" }).where(eq(s.partners.id, orgA));
    expect(await portalOpenUnit(slot.handed)).toEqual(again);
    expect(await openUnitDetails(db, ana, slot.handed)).toEqual(NO);
    await db.update(s.partners).set({ status: "approved" }).where(eq(s.partners.id, orgA));
    expect(await opens()).toHaveLength(0);
  });

  test("if the audit row can't be written, nothing is returned", async () => {
    const broken = new Proxy(db, {
      get: (t, k) =>
        k === "transaction"
          ? (fn: (tx: unknown) => Promise<unknown>) =>
              t.transaction((tx) => fn(new Proxy(tx, { get: (x, kk) => (kk === "insert" ? () => { throw new Error("no audit"); } : Reflect.get(x, kk, x)) })))
          : Reflect.get(t, k, t),
    }) as Database;
    await expect(openUnitDetails(broken, ana, slot.handed)).rejects.toThrow("no audit");
  });

  test("an hourly limit per member", async () => {
    await db.insert(s.portalAuditEvents).values(
      Array.from({ length: UNIT_OPENS_PER_HOUR }, () => ({ partnerId: orgA, actorKind: "member", actorMemberId: ana.memberId, action: "unit.details_opened", entityType: "unit" })),
    );
    expect(await openUnitDetails(db, ana, slot.handed)).toMatchObject({ ok: false, error: expect.stringContaining("last hour") });
    expect((await openUnitDetails(db, ben, slot.handed)).ok).toBe(true);
  });

  test("overview, export data, page shape and preview carry no value and no encrypted column", async () => {
    const preview = (await previewViewer(db, orgA))!;
    const text = JSON.stringify([await portalWorkspace(db, ana), await portalWorkspace(db, preview), await unitDetailsShape(db, ana, slot.handed)]);
    for (const k of Object.keys(stockId)) for (const v of valuesOf(k)) expect(text).not.toContain(v);
    expect(text).not.toMatch(/ciphertext|authTag|stockAccountId/);
    expect(await openUnitDetails(db, preview, slot.handed)).toEqual({ ok: false, error: "Not allowed." });
    expect(await unitDetailsShape(db, preview, slot.handed)).toBeNull();
  });

  test("nothing sensitive is logged, even when an account can't be decrypted", async () => {
    const seen: unknown[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => void seen.push(...a)));
    as("ana");
    expect((await portalOpenUnit(slot.handed)).ok).toBe(true);
    const [row] = await db.select().from(s.stockAccounts).where(eq(s.stockAccounts.id, stockId.handed));
    await db.update(s.stockAccounts).set({ authTag: randomBytes(16) }).where(eq(s.stockAccounts.id, row.id));
    expect(await portalOpenUnit(slot.handed)).toMatchObject({ ok: false, error: expect.stringContaining("can't be opened") });
    await db.update(s.stockAccounts).set({ authTag: row.authTag }).where(eq(s.stockAccounts.id, row.id));
    spies.forEach((x) => x.mockRestore());
    for (const v of valuesOf("handed")) expect(JSON.stringify(seen)).not.toContain(v);
  });

  test("opening changes no stock, order or warranty; the handover date alone starts the warranty", async () => {
    const snap = async () => JSON.stringify([await db.select().from(s.accountSlots), await db.select().from(s.bulkSales), await db.select().from(s.stockAccounts)]);
    const before = await snap();
    await openUnitDetails(db, ana, slot.handed);
    expect(await snap()).toBe(before);

    const free = await stock("fresh", { used: false });
    const day = new Date("2026-12-20T17:00:00Z");
    expect(await openUnitDetails(db, ana, slot.empty)).toEqual(NO);
    expect(await recordVerifiedHandover(db, { partnerId: orgA, slotId: slot.empty, stockAccountId: free, at: day, actorUserId: admin })).toMatchObject({ ok: true });
    const r = await openUnitDetails(db, ana, slot.empty);
    expect(r.ok && r.fields[1].value).toBe(madeUp("fresh").contact);
    const u = (await portalWorkspace(db, ana)).units.find((x) => x.id === slot.empty)!;
    expect(u.receivedAt?.toISOString()).toBe(day.toISOString());
    expect(u.warrantyEndsAt?.toISOString()).toBe(new Date(day.getTime() + 14 * 86_400_000).toISOString());
    const [st] = await db.select({ used: s.stockAccounts.used }).from(s.stockAccounts).where(eq(s.stockAccounts.id, free));
    expect(st.used).toBe(true);
  });
});

describe("C: the owner prepares a portal while it is off", () => {
  test("add, look and remove work; opening is refused; a stranger can do none; nothing is sent", async () => {
    env.PARTNER_PORTAL = "";
    h.session = { user: { id: customer, role: "customer" } };
    await expect(setPartnerBrandAction(orgA, "X", "gold")).rejects.toThrow();
    h.session = { user: { id: admin, role: "admin" } };
    const fd = new FormData();
    fd.set("partnerId", orgA);
    fd.set("email", "cam@example.test");
    fd.set("displayName", "Cam Sample");
    fd.set("confirmed", "on");
    const added = await addPartnerMemberAction(fd);
    expect(added.ok).toBe(true);
    expect(await setPartnerBrandAction(orgA, "Pilot Academy", "emerald")).toEqual({ ok: true });
    expect((await portalWorkspace(db, (await previewViewer(db, orgA))!)).brand.displayName).toBe("Pilot Academy");
    expect(await setPartnerPortalAction(orgB, true)).toMatchObject({ ok: false });
    if (added.ok) expect(await removePartnerMemberAction(orgA, added.memberId)).toEqual({ ok: true });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sendCode).not.toHaveBeenCalled();
    const [{ n }] = await db.select({ n: count() }).from(s.portalSignInCodes);
    expect(Number(n)).toBe(0);
  });

  test("removing a member ends their access on the very next request", async () => {
    as("ben");
    expect((await portalOpenUnit(slot.handed)).ok).toBe(true);
    h.session = { user: { id: admin, role: "admin" } };
    expect(await removePartnerMemberAction(orgA, ben.memberId)).toEqual({ ok: true });
    expect(await portalOpenUnit(slot.handed)).toEqual({ ok: false, error: "Please sign in again." });
    // Even a request that was already past the session check.
    expect(await openUnitDetails(db, ben, slot.handed)).toEqual(NO);
    as("ana");
    expect((await portalOpenUnit(slot.handed)).ok).toBe(true);
  });
});

describe("A: Copy all on one stock account", () => {
  test("labelled lines for that account only, audited with field names only", async () => {
    h.session = { user: { id: admin, role: "admin" } };
    const v = madeUp("held");
    expect(await copyAllStockSecrets(stockId.held)).toEqual({
      ok: true,
      value: `Account details\nUsername: ${v.username}\nEmail: ${v.contact}\nAccount password: ${v.accountPassword}\nEmail inbox password: ${v.codeAccess}`,
    });
    const logs = await db.select().from(s.auditLogs);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorUserId: admin, action: "stock_account.secret_accessed", entityId: stockId.held });
    expect(logs[0].metadata).toEqual({ field: "all", fields: "username,contact,accountPassword,codeAccess", count: 4, mode: "copy_all", found: true });
    for (const x of valuesOf("held")) expect(JSON.stringify(logs)).not.toContain(x);
    // The single buttons still work.
    expect(await revealStockSecret(stockId.held, "contact", "copy")).toEqual({ ok: true, value: v.contact });
  });

  test("only an admin, only a real account, and it counts toward the hourly limit per field", async () => {
    await expect(copyAllStockSecrets(stockId.held)).rejects.toThrow();
    h.session = { user: { id: customer, role: "customer" } };
    await expect(copyAllStockSecrets(stockId.held)).rejects.toThrow();
    h.session = { user: { id: admin, role: "admin" } };
    expect(await copyAllStockSecrets("nope")).toEqual({ ok: false, error: "Not found." });
    await db.insert(s.auditLogs).values(
      Array.from({ length: 49 }, () => ({ actorUserId: admin, action: "stock_account.secret_accessed", entityType: "stock_account", metadata: { count: 4 } })),
    );
    expect((await copyAllStockSecrets(stockId.held)).ok).toBe(true); // 196 + 4 = 200
    expect(await revealStockSecret(stockId.held, "contact", "reveal")).toMatchObject({ ok: false });
    expect(await copyAllStockSecrets(stockId.held)).toMatchObject({ ok: false });
  });
});
