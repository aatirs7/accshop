import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Invented partners, sales and sheet rows in an in-memory database.
const h = vi.hoisted(() => ({ db: null as unknown as Database, admin: null as null | string, cookies: {} as Record<string, string> }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (h.cookies[n] ? { value: h.cookies[n] } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/auth-helpers", () => {
  const gate = async () => {
    if (!h.admin) throw new Error("NOT_FOUND");
    return { id: h.admin, role: "admin" };
  };
  return { requireAdmin: gate, requireAdminPage: gate };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { env } from "@/lib/env";
import { historicalDryRun } from "@/actions/admin/historical";
import { confirmArchiveWarranty, importToArchive, previewArchiveImport, reopenArchiveWarranty, undoArchiveImport } from "@/actions/admin/archive";
import { importArchive, listImports, ownerArchive, partnerArchive } from "@/lib/historical/archive";
import { readTab } from "@/lib/historical/sheet";
import { sampleArchive } from "@/lib/historical/sample";
import { issueTicket, ticketHolds, TICKET_MINUTES } from "@/lib/historical/ticket";
import { createPortalSession } from "@/lib/portal/sessions";
import { portalWorkspace } from "@/lib/portal/workspace";
import { dashboardData, overviewMoney } from "@/lib/admin/dashboard";
import { allOrderRows, countRows, filterRows } from "@/lib/admin/orders-view";
import { partnerAttribution } from "@/lib/partners/attribution";
import { orderReconciliation, supplierFinance } from "@/lib/finance/reports";
import { asidFeedWithSources } from "@/lib/feeds/asid";
import * as reporting from "@/lib/db/queries/reporting";
import PortalArchivePage from "@/app/partner-portal/(workspace)/archive/page";
import ArchivePage from "@/app/admin/partners/archive/page";
import ArchivePreviewPage from "@/app/admin/partners/archive/preview/page";
import HistoricalPage from "@/app/admin/partners/historical/page";

let db: Database;
let owner: string, second: string, orgA: string, orgB: string, suspended: string;
const NOW = new Date("2026-12-23T17:00:00Z");
const HEAD = "Date Delivered,Status,Warranty ends,Client,Delivered By";
const sheet = (...lines: string[]) => [HEAD, ...lines].join("\n");
const LINES = ["9/8,🟢 Delivered,9/22,,", "11/20,Replaced,12/4/2026, Sam ,Kim", "12/3,Given out,ask Kim,,", "12/9,Pending,,,", "12/20,🟢 Delivered,1/3,,", "12/21,Refunded,1/4,,", "12/22,Returned,12/5,,"];
const FILE = [{ tab: "Main", text: sheet(...LINES) }];
const YEARS = (tab = "Main") => [{ tab, added: 2026, fromRow: null, fromYear: null, warranty: null }];

type Tabs = { tab: string; text: string }[];
const dry = (tabs: Tabs, years = tabs.flatMap((t) => YEARS(t.tab))) => historicalDryRun({ tabs, buyers: [], years });
async function dryTicket(tabs: Tabs) {
  const r = await dry(tabs);
  if (!r.ok || !r.importCheck?.ready) throw new Error(JSON.stringify(r));
  return r.importCheck.ticket;
}
async function previewed(tabs: Tabs, partnerId = orgA) {
  const r = await previewArchiveImport({ tabs, partnerId, ticket: await dryTicket(tabs) });
  if (!r.ok) throw new Error(r.error);
  return r;
}
async function bringIn(tabs: Tabs = FILE, partnerId = orgA) {
  const p = await previewed(tabs, partnerId);
  return importToArchive({ tabs, partnerId, ticket: p.ticket, confirmedRows: p.rows.length });
}
async function clear() {
  for (const i of await listImports(db)) if (!i.undoneAt) await undoArchiveImport(i.id);
}

const OWN = ["historical_deliveries", "historical_imports"];
/** Every row of every table but the archive's own two, as one fingerprint each. */
async function everythingElse() {
  const names = await db.execute<{ t: string }>(sql`select table_name t from information_schema.tables where table_schema = 'public' order by 1`);
  const out: Record<string, string> = {};
  for (const { t } of names.rows) if (!OWN.includes(t)) out[t] = (await db.execute<{ f: string }>(sql`select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') f from ${sql.identifier(t)} x`)).rows[0].f;
  return out;
}
/** Every figure, list, search, count and feed the shop shows. */
async function everyFigure() {
  const rows = await allOrderRows(db, NOW);
  return JSON.stringify({
    money: await overviewMoney(db, [{}, { from: new Date("2026-12-01T05:00:00Z"), to: NOW }]),
    dashboard: await dashboardData(db, NOW),
    orders: rows,
    counts: countRows(rows),
    search: ["", "Sam", "Main", "Delivered", "Pilot"].map((q) => filterRows(rows, { q })),
    attribution: [...(await partnerAttribution(db, [orgA, orgB], NOW))],
    suppliers: await supplierFinance(db, NOW),
    reconciliation: await orderReconciliation(db),
    feed: await asidFeedWithSources(db, NOW),
    reporting: [await reporting.revenueSummary(), await reporting.bulkSalesSummary(), await reporting.manualOrdersSummary(), await reporting.replacementsSummary(), await reporting.railMix(), await reporting.sourceMix(), await reporting.topCustomers(), await reporting.commissionSummary(), await reporting.partnerVolumes()],
    workspace: await portalWorkspace(db, { sessionId: "x", memberId: "x", partnerId: orgA, displayName: "x", businessName: "x", role: "member", trusted: true }, NOW),
  });
}

beforeAll(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  h.db = db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const user = async (email: string, role = "customer") => (await db.insert(s.users).values({ email, role } as never).returning())[0].id;
  owner = await user("ha-owner@example.test", "admin");
  second = await user("ha-second@example.test", "admin");
  const buyer = await user("ha-buyer@example.test");
  const org = async (businessName: string, status = "approved") => (await db.insert(s.partners).values({ businessName, status, portalEnabledAt: NOW } as never).returning())[0].id;
  orgA = await org("Pilot Org");
  orgB = await org("Other Org");
  suspended = await org("Gone Org", "suspended");
  // One of everything that is counted somewhere.
  const at = new Date("2026-12-19T17:00:00Z");
  const [p] = await db.insert(s.products).values({ slug: "ha", name: "Sample", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  const [o] = await db.insert(s.orders).values({ orderCode: "HA-1", userId: buyer, productId: p.id, quantity: 1, unitPriceCents: 50000, totalCents: 50000, paymentMethod: "blitz", paymentStatus: "paid", paidAt: at, createdAt: at } as never).returning();
  await db.insert(s.deliverables).values({ orderId: o.id, costCents: 18000 });
  const [b] = await db.insert(s.bulkSales).values({ coachName: "Pilot Org", accounts: 2, revenueCents: 60000, profitCents: 24000, soldAt: at, createdAt: at, paymentStatus: "paid" }).returning();
  await db.insert(s.bulkPaymentLinks).values({ bulkSaleId: b.id, orderCode: "WS-HA", token: "ha-token", partnerId: orgA, productId: p.id, quantity: 2, unitPriceCents: 30000, totalCents: 60000, expiresAt: NOW });
  await db.insert(s.accountSlots).values([1, 2].map((position) => ({ kind: "bulk" as const, bulkSaleId: b.id, position, deliveredAt: position === 1 ? at : null })));
  await db.insert(s.manualOrders).values({ customerName: "Sam", amountCents: 45000, accounts: 1, soldAt: at, createdAt: at });
  await db.insert(s.replacements).values({ accounts: 1, costCents: 18000, replacedAt: at });
}, 120_000);
beforeEach(async () => {
  h.admin = owner;
  h.cookies = {};
  env.HISTORICAL_IMPORT = "on";
  env.HISTORICAL_ARCHIVE_PORTAL = "";
  env.PARTNER_PORTAL = "";
  await clear();
});

describe("the import switch", () => {
  test("is off by default, and only exactly on turns it on", async () => {
    const parsed = (await import("@/lib/env")).env;
    expect([process.env.HISTORICAL_IMPORT, process.env.HISTORICAL_ARCHIVE_PORTAL]).toEqual([undefined, undefined]);
    const ticket = await dryTicket(FILE);
    const ok = await previewed(FILE);
    for (const v of ["", "off", "true", "1", "ON", " on"]) {
      parsed.HISTORICAL_IMPORT = v;
      const r = await dry(FILE);
      expect(r.ok && "importCheck" in r).toBe(false);
      expect(await previewArchiveImport({ tabs: FILE, partnerId: orgA, ticket })).toEqual({ ok: false, error: "Importing is switched off." });
      expect(await importToArchive({ tabs: FILE, partnerId: orgA, ticket: ok.ticket, confirmedRows: 7 })).toEqual({ ok: false, error: "Importing is switched off." });
      expect(renderToStaticMarkup(await HistoricalPage())).toContain("Importing is switched off");
    }
    expect(await db.$count(s.historicalDeliveries)).toBe(0);
  });

  test("a wrong import can still be undone with the switch off", async () => {
    expect(await bringIn()).toEqual({ ok: true, already: false, rows: 7 });
    env.HISTORICAL_IMPORT = "";
    const [i] = (await listImports(db)).filter((x) => !x.undoneAt);
    expect(await undoArchiveImport(i.id)).toEqual({ ok: true });
    expect(await db.$count(s.historicalDeliveries)).toBe(0);
  });

  test("every action is for the owner only", async () => {
    h.admin = null;
    for (const call of [() => previewArchiveImport({}), () => importToArchive({}), () => undoArchiveImport("x"), () => confirmArchiveWarranty(["x"]), () => reopenArchiveWarranty("x"), () => ArchivePage({ searchParams: Promise.resolve({}) }), () => ArchivePreviewPage()]) await expect(call()).rejects.toThrow("NOT_FOUND");
  });
});

describe("a clean dry run of the same content comes first", () => {
  test("no ticket, an edited ticket, another file, name, partner, admin or an old one is refused", async () => {
    const ticket = await dryTicket(FILE);
    const { ticket: seen } = await previewed(FILE);
    const other = [{ tab: "Main", text: FILE[0].text.replace("9/22", "9/23") }];
    const renamed = [{ ...FILE[0], tab: "Main 2" }];
    for (const [tabs, t] of [[FILE, ""], [FILE, ticket.replace(/.$/, (c) => (c === "0" ? "1" : "0"))], [other, ticket], [renamed, ticket], [FILE, seen]] as const)
      expect(await previewArchiveImport({ tabs, partnerId: orgA, ticket: t })).toMatchObject({ ok: false, error: expect.stringContaining("Run it again") });
    // The import wants the preview's signature, not the dry run's, for that partner and that number of rows.
    const refused = { ok: false, error: expect.stringContaining("Run it again") };
    expect(await importToArchive({ tabs: FILE, partnerId: orgA, ticket, confirmedRows: 7 })).toMatchObject(refused);
    expect(await importToArchive({ tabs: FILE, partnerId: orgB, ticket: seen, confirmedRows: 7 })).toMatchObject(refused);
    expect(await importToArchive({ tabs: other, partnerId: orgA, ticket: seen, confirmedRows: 7 })).toMatchObject(refused);
    expect(await importToArchive({ tabs: FILE, partnerId: orgA, ticket: seen, confirmedRows: 6 })).toMatchObject(refused);
    expect((await importToArchive({ tabs: FILE, partnerId: orgA, ticket: seen })).ok).toBe(false);
    h.admin = second;
    expect(await importToArchive({ tabs: FILE, partnerId: orgA, ticket: seen, confirmedRows: 7 })).toMatchObject(refused);
    const read = [{ tab: "Main", rows: readTab("Main", FILE[0].text).rows }];
    const old = issueTicket("dry run", read, owner, "", Date.now() - (TICKET_MINUTES + 1) * 60_000);
    expect(ticketHolds(old, "dry run", read, owner)).toBe(false);
    expect(await db.$count(s.historicalImports, isNull(s.historicalImports.undoneAt))).toBe(0);
  });

  test("a dry run that is not clean gives no ticket and says why", async () => {
    const check = async (lines: string[], years?: ReturnType<typeof YEARS>) => {
      const r = await dry([{ tab: "Main", text: sheet(...lines) }], years);
      return r.ok ? r.importCheck : r;
    };
    expect(await check(LINES, [])).toMatchObject({ ready: false, reasons: [expect.stringContaining("7 of 7 rows have no clear Date Added")] });
    expect(await check(["12/20,Delivered,,,", ",Delivered,,,"])).toMatchObject({ ready: false });
    expect(await check(["12/20,Delivered,,,", "soon,Delivered,,,"])).toMatchObject({ ready: false });
    expect(await check(["12/20/2025,Delivered,,,"])).toMatchObject({ ready: false, reasons: [expect.stringContaining("another year than 2026")] });
    expect(await check(["12/24,Delivered,,,"])).toMatchObject({ ready: false, reasons: [expect.stringContaining("after today")] });
    expect(await check([])).toMatchObject({ ready: false });
  });

  test("a file with a sixth column or a login in it never gets this far", async () => {
    const secret = "Blue" + "Fox!29x";
    const { ticket } = await previewed(FILE);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const text of [`${HEAD},Note\n9/8,Delivered,,,,hello`, sheet(`9/8,Delivered,,${secret},`)]) {
      const tabs = [{ tab: "Main", text }];
      for (const r of [await dry(tabs), await previewArchiveImport({ tabs, partnerId: orgA, ticket }), await importToArchive({ tabs, partnerId: orgA, ticket, confirmedRows: 1 })]) {
        expect(r).toMatchObject({ ok: false, error: "The file was refused." });
        expect(JSON.stringify(r)).not.toContain(secret);
      }
    }
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("what is saved", () => {
  test("each row keeps the sheet's own words, and only what can be read without guessing", async () => {
    await bringIn();
    const rows = (await ownerArchive(db)).sort((a, b) => a.row - b.row);
    const short = rows.map((r) => [r.row, r.addedText, r.addedDay, r.statusText, r.status, r.warrantyText, r.warrantyDay, r.warrantyState, r.warrantyReading]);
    expect(short).toEqual([
      [2, "9/8", "2026-09-08", "🟢 Delivered", "delivered", "9/22", "2026-09-22", "read", null],
      [3, "11/20", "2026-11-20", "Replaced", "replaced", "12/4/2026", "2026-12-04", "read", null],
      [4, "12/3", "2026-12-03", "Given out", "unknown", "ask Kim", null, "unclear", null],
      [5, "12/9", "2026-12-09", "Pending", "pending", "", null, "empty", null],
      [6, "12/20", "2026-12-20", "🟢 Delivered", "delivered", "1/3", null, "needs_confirmation", "2027-01-03"],
      [7, "12/21", "2026-12-21", "Refunded", "refunded", "1/4", null, "needs_confirmation", "2027-01-04"],
      [8, "12/22", "2026-12-22", "Returned", "returned", "12/5", null, "needs_confirmation", "2027-12-05"],
    ]);
    expect(rows.map((r) => [r.clientText, r.byText])).toEqual([["", ""], [" Sam ", "Kim"], ["", ""], ["", ""], ["", ""], ["", ""], ["", ""]]);
    expect(new Set(rows.map((r) => `${r.partnerName}/${r.tab}`))).toEqual(new Set(["Pilot Org/Main"]));
  });

  test("55 rows shaped like the owner's: all come in, all delivered, nobody invented", async () => {
    const lines = Array.from({ length: 55 }, (_, i) => `${9 + Math.floor(i / 20)}/${(i % 20) + 1},🟢 Delivered,${9 + Math.floor(i / 20)}/${(i % 20) + 9},,`);
    const p = await previewed([{ tab: "Main", text: sheet(...lines, "12/15,🟢 Delivered,12/29,,") }]);
    expect(p.rows).toHaveLength(56);
    expect(p.rows.every((r) => r.status === "delivered" && r.warrantyState === "read" && r.clientText === "" && r.byText === "")).toBe(true);
  });

  test("a date that could be either way round is not guessed", async () => {
    const r = await dry([{ tab: "Main", text: sheet("3/4,Delivered,4/5,,") }]);
    expect(r.ok && r.importCheck).toMatchObject({ ready: false });
    const p = await previewed([{ tab: "Main", text: sheet("4/4,Delivered,5/6,,") }]);
    expect(p.rows[0]).toMatchObject({ addedDay: "2026-04-04", warrantyDay: null, warrantyState: "unclear" });
  });
});

describe("a warranty end in the next year waits for the owner", () => {
  const state = async () => (await ownerArchive(db)).sort((a, b) => a.row - b.row).slice(4).map((r) => [r.warrantyDay, r.warrantyState]);
  const ids = async () => (await ownerArchive(db)).sort((a, b) => a.row - b.row).map((r) => r.id);

  test("one by one, taken back, and all at once except the one that looks like a slip", async () => {
    await bringIn();
    const id = await ids();
    expect(await confirmArchiveWarranty([id[4]])).toEqual({ ok: true });
    expect(await state()).toEqual([["2027-01-03", "confirmed"], [null, "needs_confirmation"], [null, "needs_confirmation"]]);
    expect(await reopenArchiveWarranty(id[4])).toEqual({ ok: true });
    expect((await state())[0]).toEqual([null, "needs_confirmation"]);
    // Rows that wait for nothing are left alone, whoever sends them.
    expect(await confirmArchiveWarranty(id)).toEqual({ ok: true });
    expect(await state()).toEqual([["2027-01-03", "confirmed"], ["2027-01-04", "confirmed"], [null, "needs_confirmation"]]);
    expect((await ownerArchive(db)).filter((r) => r.warrantyState === "unclear" || r.warrantyState === "empty")).toHaveLength(2);
    expect(await confirmArchiveWarranty([id[6]])).toEqual({ ok: true });
    expect((await state())[2]).toEqual(["2027-12-05", "confirmed"]);
    expect((await confirmArchiveWarranty(id)).ok).toBe(false);
    expect((await reopenArchiveWarranty(id[0])).ok).toBe(false);
    const [row] = await db.select().from(s.historicalDeliveries).where(eq(s.historicalDeliveries.id, id[4]));
    expect(row).toMatchObject({ confirmedBy: owner, warrantyText: "1/3" });
  });

  test("the database refuses a date nobody confirmed", async () => {
    await bringIn();
    const id = (await ids())[4];
    await expect(db.update(s.historicalDeliveries).set({ warrantyDay: "2027-01-03" }).where(eq(s.historicalDeliveries.id, id))).rejects.toThrow();
    await expect(db.update(s.historicalDeliveries).set({ warrantyDay: "2027-01-03", warrantyState: "confirmed" }).where(eq(s.historicalDeliveries.id, id))).rejects.toThrow();
  });
});

describe("importing twice, partly, or by mistake", () => {
  test("the same content adds nothing, even renamed, reordered or sent twice at once", async () => {
    const p = await previewed(FILE);
    const send = () => importToArchive({ tabs: FILE, partnerId: orgA, ticket: p.ticket, confirmedRows: 7 });
    const both = await Promise.all([send(), send()]);
    expect(both.map((r) => r.ok && r.already).sort()).toEqual([false, true]);
    expect(await send()).toEqual({ ok: true, already: true, rows: 7 });
    const renamed = [{ tab: "Copy of Main", text: FILE[0].text.replace(/\n/g, "\r\n") }];
    expect(await bringIn(renamed)).toEqual({ ok: true, already: true, rows: 7 });
    expect(await db.$count(s.historicalDeliveries)).toBe(7);
    expect((await listImports(db)).filter((i) => !i.undoneAt)).toHaveLength(1);
  });

  test("another partner, a changed file under the same tab, or an overlap is refused whole", async () => {
    await bringIn();
    const tryIt = async (tabs: Tabs, partnerId: string) => previewArchiveImport({ tabs, partnerId, ticket: await dryTicket(tabs) });
    expect(await tryIt(FILE, orgB)).toMatchObject({ ok: false, error: expect.stringContaining("another partner") });
    expect(await tryIt([{ tab: "Main", text: sheet(...LINES, "12/1,Delivered,,,") }], orgA)).toMatchObject({ ok: false, error: expect.stringContaining("this file is different") });
    expect(await tryIt([...FILE, { tab: "Second", text: sheet("12/1,Delivered,,,", "12/13,Delivered,,,") }], orgA)).toMatchObject({ ok: false, error: expect.stringContaining("already in the archive") });
    expect(await tryIt(FILE, suspended)).toMatchObject({ ok: false, error: expect.stringContaining("Pick the partner") });
    expect(await tryIt([FILE[0], { ...FILE[0], tab: "Twin" }], orgA)).toMatchObject({ ok: false });
    // A second tab on its own is fine.
    expect(await bringIn([{ tab: "Second", text: sheet("12/1,Delivered,,,", "12/13,Delivered,,,") }])).toEqual({ ok: true, already: false, rows: 2 });
    expect(await db.$count(s.historicalDeliveries)).toBe(9);
  });

  test("a failure in the middle saves nothing, and the log never holds a cell", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`alter table historical_deliveries add constraint made_up check (source_row < 6)`);
    const r = await bringIn();
    await db.execute(sql`alter table historical_deliveries drop constraint made_up`);
    expect(r).toEqual({ ok: false, error: "The import did not finish. Nothing was saved. Try again." });
    expect([await db.$count(s.historicalDeliveries), await db.$count(s.historicalImports, isNull(s.historicalImports.undoneAt))]).toEqual([0, 0]);
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/Sam|Kim|9\/8/);
    log.mockRestore();
  });

  test("undo takes out that import only, once, keeps the record, and the file can come back", async () => {
    await bringIn();
    await bringIn([{ tab: "Second", text: sheet("12/13,Delivered,,,") }]);
    const [first] = (await listImports(db)).filter((i) => !i.undoneAt && i.rows === 7);
    expect(await undoArchiveImport(first.id)).toEqual({ ok: true });
    expect((await undoArchiveImport(first.id)).ok).toBe(false);
    expect((await ownerArchive(db)).map((r) => r.tab)).toEqual(["Second"]);
    const [kept] = await db.select().from(s.historicalImports).where(eq(s.historicalImports.id, first.id));
    expect(kept).toMatchObject({ undoneBy: owner, rowCount: 7 });
    expect(await bringIn()).toEqual({ ok: true, already: false, rows: 7 });
  });
});

describe("nothing else moves", () => {
  test("a row can point to its import, its partner and an admin, and to nothing else", async () => {
    const r = await db.execute<{ t: string }>(sql`select distinct confrelid::regclass::text t from pg_constraint where contype = 'f' and conrelid = 'historical_deliveries'::regclass order by 1`);
    expect(r.rows.map((x) => x.t)).toEqual(["historical_imports", "partners", "users"]);
    const refs = await db.execute(sql`select 1 from pg_constraint where contype = 'f' and confrelid in ('historical_deliveries'::regclass, 'historical_imports'::regclass) and conrelid <> 'historical_deliveries'::regclass`);
    expect(refs.rows).toEqual([]);
    // Orders near the same date are shown in the dry run and never saved with a row.
    const names = await db.execute<{ c: string }>(sql`select column_name c from information_schema.columns where table_name in ('historical_deliveries', 'historical_imports')`);
    expect(names.rows.map((x) => x.c).join(" ")).not.toMatch(/order|sale|slot|stock|student|cents|discord/);
  });

  test("every other table and every figure is identical through preview, import, confirm and undo", async () => {
    const before = await everythingElse();
    const figures = await everyFigure();
    expect(Object.keys(before).length).toBeGreaterThan(50);
    expect(before.audit_logs).toBeDefined();
    const same = async () => {
      expect(await everythingElse()).toEqual(before);
      expect(await everyFigure()).toBe(figures);
    };
    const p = await previewed(FILE);
    await same();
    expect((await importToArchive({ tabs: FILE, partnerId: orgA, ticket: p.ticket, confirmedRows: 7 })).ok).toBe(true);
    expect(await db.$count(s.historicalDeliveries)).toBe(7);
    await same();
    await confirmArchiveWarranty((await ownerArchive(db)).map((r) => r.id));
    await same();
    await clear();
    await same();
  }, 120_000);

  test("the figures do react to a real sale, so the check above means something", async () => {
    const figures = await everyFigure();
    const undo = new Error("undo");
    await db.transaction(async (tx) => {
      h.db = tx as unknown as Database;
      const real = db;
      db = tx as unknown as Database;
      try {
        await tx.insert(s.manualOrders).values({ customerName: "New", amountCents: 100, accounts: 1, soldAt: NOW, createdAt: NOW });
        expect(await everyFigure()).not.toBe(figures);
      } finally {
        h.db = db = real;
      }
      throw undo;
    }).catch((e) => { if (e !== undo) throw e; });
  });

  test("nothing in the everyday admin leads to the archive or the dry run", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const linking = files("src").filter((f) => /partners\/(historical|archive)/.test(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/")).sort();
    expect(linking).toEqual(["src/actions/admin/archive.ts", "src/app/admin/partners/archive/page.tsx", "src/app/admin/partners/archive/preview/page.tsx", "src/components/crm/archive-import.tsx"]);
  });

  test("only the archive's own file names its tables, so no export, search, report or assistant can read them", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const naming = files("src").filter((f) => /historicalDeliveries|historicalImports|historical_deliveries|historical_imports/.test(readFileSync(f, "utf8")));
    expect(naming.map((f) => f.replace(/\\/g, "/")).sort()).toEqual(["src/lib/db/schema.ts", "src/lib/historical/archive.ts"]);
    const using = files("src").filter((f) => /historical\/archive"/.test(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/")).sort();
    expect(using).toEqual(["src/actions/admin/archive.ts", "src/app/admin/partners/archive/page.tsx", "src/app/admin/partners/historical/page.tsx", "src/app/partner-portal/(workspace)/archive/page.tsx"]);
    const own = readFileSync("src/lib/historical/archive.ts", "utf8");
    expect(/from "@\/lib\/db\/schema"/.test(own) && /import \{ historicalDeliveries, historicalImports, partners \}/.test(own)).toBe(true);
  });
});

describe("the partner's view", () => {
  async function signIn(partnerId: string) {
    const [m] = await db.insert(s.partnerMembers).values({ partnerId, email: `${partnerId}-${Date.now()}-${Math.random()}@example.test`, displayName: "Member" }).returning();
    const { token } = await createPortalSession(db, { memberId: m.id, partnerId, trusted: false, deviceLabel: "Test", method: "code", now: new Date() });
    h.cookies = { acc_portal: token };
  }

  test("needs its own switch, the portal's switch, and a signed-in member", async () => {
    await bringIn();
    env.PARTNER_PORTAL = "on";
    await signIn(orgA);
    for (const v of ["", "true", "1", "ON"]) {
      env.HISTORICAL_ARCHIVE_PORTAL = v;
      await expect(PortalArchivePage()).rejects.toThrow("NOT_FOUND");
    }
    env.HISTORICAL_ARCHIVE_PORTAL = "on";
    expect(renderToStaticMarkup(await PortalArchivePage())).toContain("Sep 8, 2026");
    env.PARTNER_PORTAL = "";
    await expect(PortalArchivePage()).rejects.toThrow("NOT_FOUND");
    env.PARTNER_PORTAL = "on";
    h.cookies = {};
    await expect(PortalArchivePage()).rejects.toThrow("REDIRECT /partner-portal/sign-in");
  });

  test("shows that organization only, and nothing internal", async () => {
    await bringIn();
    await bringIn([{ tab: "Hidden tab", text: sheet("12/13,Delivered,12/27,Other Client,") }], orgB);
    env.PARTNER_PORTAL = env.HISTORICAL_ARCHIVE_PORTAL = "on";
    await signIn(orgB);
    const b = renderToStaticMarkup(await PortalArchivePage());
    expect(b).toContain("Other Client");
    expect(b).not.toMatch(/Sam|Kim|Sep 8/);
    await signIn(orgA);
    const a = renderToStaticMarkup(await PortalArchivePage());
    expect(a).not.toMatch(/Other Client|Hidden tab|Main|row 2|2027|Yes,|Take it back/);
    expect(a).toContain("Year not confirmed yet");
    expect(Object.keys((await partnerArchive(db, orgA))[0]).sort()).toEqual(["addedDay", "addedText", "byText", "clientText", "id", "status", "statusText", "warrantyDay", "warrantyState", "warrantyText"]);
  });
});

describe("the owner's pages", () => {
  test("the preview is invented, says so, and touches no table", async () => {
    const before = [await everythingElse(), await db.$count(s.historicalDeliveries), await db.$count(s.historicalImports)];
    const html = renderToStaticMarkup(await ArchivePreviewPage());
    expect(html).toContain("Every row here is invented");
    expect(html).toContain("warranty ends need your confirmation");
    expect([await everythingElse(), await db.$count(s.historicalDeliveries), await db.$count(s.historicalImports)]).toEqual(before);
    const sample = sampleArchive();
    expect(new Set(sample.map((r) => r.status)).size).toBe(6);
    expect(new Set(sample.map((r) => r.warrantyState))).toEqual(new Set(["read", "empty", "unclear", "needs_confirmation"]));
  });

  test("empty, then the rows with their counts, then the partner's look", async () => {
    const page = async (as?: string) => renderToStaticMarkup(await ArchivePage({ searchParams: Promise.resolve({ as }) }));
    expect(await page()).toContain("The archive is empty");
    await bringIn();
    const html = await page();
    expect(html).toContain("7 of 7 rows");
    expect(html).toContain("Date Added to Sheet");
    expect(html).toContain("Main, row 2");
    expect(html).toContain("Undo import");
    const theirs = await page(orgA);
    expect(theirs).toContain("Partner access is off");
    expect(theirs).not.toMatch(/Main, row 2|Undo import|2027/);
    // An id that isn't in the archive is simply the owner's own view.
    expect(await page("nope")).toContain("Undo import");
  });

  test("plain words: no em or en dashes in anything new", () => {
    for (const f of ["src/actions/admin/archive.ts", "src/components/crm/archive-list.tsx", "src/components/crm/archive-owner.tsx", "src/components/crm/archive-import.tsx", "src/app/admin/partners/archive/page.tsx", "src/app/admin/partners/archive/preview/page.tsx", "src/app/partner-portal/(workspace)/archive/page.tsx", "src/lib/historical/plan.ts", "src/lib/historical/archive.ts"]) expect(readFileSync(f, "utf8")).not.toMatch(/[\u2013\u2014]/);
  });
});

test("direct calls below the actions keep the same rules", async () => {
  const tabs = [{ tab: "Main", rows: readTab("Main", FILE[0].text).rows }];
  expect(await importArchive(db, { tabs, partnerId: "nobody", actorUserId: owner, today: "2026-12-23" })).toMatchObject({ ok: false });
  expect(await importArchive(db, { tabs, partnerId: orgA, actorUserId: owner, today: "2026-12-01" })).toMatchObject({ ok: false, blockers: expect.arrayContaining([expect.objectContaining({ row: 6 })]) });
  expect(await db.$count(s.historicalDeliveries, and(eq(s.historicalDeliveries.partnerId, orgA)))).toBe(0);
});
