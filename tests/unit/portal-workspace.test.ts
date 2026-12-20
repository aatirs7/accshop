import { beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Every organization, order and unit here is fictional.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  return { db: null as unknown as Database };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { portalWorkspace, unitStatus } from "@/lib/portal/workspace";
import { updateOwnUnit } from "@/lib/portal/units";
import { brandFor, brandStyle } from "@/lib/portal/brand";
import { setPartnerBrand } from "@/lib/portal/members";
import type { PortalViewer } from "@/lib/portal/sessions";

let db: Database;
let orgA: string, orgB: string, productId: string, supplierId: string;
let paidA: string, unpaidA: string, expiredA: string, paidB: string;
const slot: Record<string, string> = {};
const NOW = new Date("2026-12-21T15:00:00Z");
const HANDOVER = new Date("2026-12-19T15:00:00Z");

const viewer = (partnerId: string, memberId: string): PortalViewer => ({
  sessionId: "sess",
  memberId,
  partnerId,
  displayName: "Test Member",
  businessName: partnerId === orgA ? "Pilot Org" : "Other Org",
  role: "member",
  trusted: true,
});
let memberA: string, memberB: string;

async function stock(n: number) {
  const [row] = await db
    .insert(s.stockAccounts)
    .values({ supplierId, productId, ciphertext: Buffer.from(`c${n}`), iv: Buffer.from("iv"), authTag: Buffer.from("tag"), used: true, reviewStatus: "approved" } as never)
    .returning();
  return row.id;
}

async function linkOrder(partnerId: string, code: string, qty: number, status: string, opts: { expiresAt?: Date; createdAt?: Date } = {}) {
  const created = opts.createdAt ?? new Date("2026-12-19T12:00:00Z");
  const [sale] = await db
    .insert(s.bulkSales)
    .values({ coachName: "Org", accounts: qty, revenueCents: qty * 30000, profitCents: qty * 9999, soldAt: created, paymentStatus: status, notes: "INTERNAL-SALE-NOTE", createdAt: created })
    .returning();
  await db.insert(s.bulkPaymentLinks).values({
    bulkSaleId: sale.id,
    orderCode: code,
    token: `tok-${code}`,
    partnerId,
    productId,
    quantity: qty,
    unitPriceCents: 30000,
    totalCents: qty * 30000,
    buyerEmail: "buyer-secret@example.test",
    expiresAt: opts.expiresAt ?? new Date("2026-12-30T00:00:00Z"),
    paidAt: status === "paid" ? created : null,
    createdAt: created,
  });
  return sale.id;
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [p] = await db
    .insert(s.products)
    .values({ slug: "pw-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "SECRET-SUPPLIER", defaultCostCents: 20000 } as never).returning();
  supplierId = sup.id;
  const [a] = await db.insert(s.partners).values({ businessName: "Pilot Org", status: "approved", notes: "INTERNAL-PARTNER-NOTE", portalBrand: { displayName: "Pilot Academy", accent: "emerald" } }).returning();
  const [b] = await db.insert(s.partners).values({ businessName: "Other Org", status: "approved" }).returning();
  orgA = a.id;
  orgB = b.id;
  const [ma] = await db.insert(s.partnerMembers).values({ partnerId: orgA, email: "a@example.test", displayName: "A" }).returning();
  const [mb] = await db.insert(s.partnerMembers).values({ partnerId: orgB, email: "b@example.test", displayName: "B" }).returning();
  memberA = ma.id;
  memberB = mb.id;

  paidA = await linkOrder(orgA, "WS-PAIDAAAA", 4, "paid");
  unpaidA = await linkOrder(orgA, "WS-UNPAIDAA", 2, "unpaid");
  expiredA = await linkOrder(orgA, "WS-EXPIREDA", 1, "unpaid", { expiresAt: new Date("2026-12-20T00:00:00Z") });
  paidB = await linkOrder(orgB, "WS-PAIDBBBB", 1, "paid");

  // Org A's paid order: unit 1 received, unit 2 ready (stock held), unit 3 being sourced,
  // unit 4 received then replaced by a replacement that was also received.
  const ins = async (bulkSaleId: string, position: number, v: Partial<typeof s.accountSlots.$inferInsert>) => {
    const [row] = await db
      .insert(s.accountSlots)
      .values({ kind: "bulk", bulkSaleId, position, recipient: "ADMIN-RECIPIENT-TEXT", supplierId, unitCostCents: 20000, ...v })
      .returning();
    return row.id;
  };
  slot.received = await ins(paidA, 1, { stockAccountId: await stock(1), assignedAt: HANDOVER, deliveredAt: HANDOVER });
  slot.ready = await ins(paidA, 2, { stockAccountId: await stock(2), assignedAt: HANDOVER });
  slot.sourcing = await ins(paidA, 3, {});
  slot.original = await ins(paidA, 4, { stockAccountId: await stock(4), deliveredAt: HANDOVER });
  slot.replacement = await ins(paidA, 5, { stockAccountId: await stock(5), deliveredAt: new Date("2026-12-21T12:00:00Z"), replacesSlotId: slot.original });
  slot.unpaid = await ins(unpaidA, 1, { stockAccountId: await stock(6) });
  slot.otherOrg = await ins(paidB, 1, { stockAccountId: await stock(7), deliveredAt: HANDOVER });
}, 60_000);

describe("partner workspace reads", () => {
  test("an organization sees only its own orders and units", async () => {
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    expect(ws.orders.map((o) => o.ref).sort()).toEqual(["WS-EXPIREDA", "WS-PAIDAAAA", "WS-UNPAIDAA"]);
    expect(ws.units.every((u) => u.orderRef === "WS-PAIDAAAA")).toBe(true);
    expect(ws.units.find((u) => u.id === slot.otherOrg)).toBeUndefined();
    const wsB = await portalWorkspace(db, viewer(orgB, memberB), NOW);
    expect(wsB.orders.map((o) => o.ref)).toEqual(["WS-PAIDBBBB"]);
    expect(wsB.units.map((u) => u.id)).toEqual([slot.otherOrg]);
  });

  test("nothing internal reaches the portal", async () => {
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    const text = JSON.stringify(ws);
    for (const secret of ["INTERNAL-SALE-NOTE", "INTERNAL-PARTNER-NOTE", "SECRET-SUPPLIER", "ADMIN-RECIPIENT-TEXT", "buyer-secret", "tok-WS-PAIDAAAA", "tok-WS-EXPIREDA"]) {
      expect(text).not.toContain(secret);
    }
    for (const key of ["stockAccountId", "supplierId", "unitCostCents", "profitCents", "ciphertext", "buyerEmail", "recipient"]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });

  test("only an unpaid, unexpired order offers its pay page", async () => {
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    const by = Object.fromEntries(ws.orders.map((o) => [o.ref, o]));
    expect(by["WS-UNPAIDAA"].payPath).toBe("/pay/w/tok-WS-UNPAIDAA");
    expect(by["WS-EXPIREDA"].payPath).toBeNull();
    expect(by["WS-PAIDAAAA"].payPath).toBeNull();
  });

  test("unit status, received count, waiting and the warranty from the owner's handover", async () => {
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    const u = Object.fromEntries(ws.units.map((x) => [x.id, x]));
    expect(u[slot.received].status).toBe("received");
    expect(u[slot.ready].status).toBe("ready");
    expect(u[slot.sourcing].status).toBe("sourcing");
    expect(u[slot.original].status).toBe("replaced");
    expect(u[slot.replacement].status).toBe("received");
    expect(u[slot.replacement].replacementFor).toBe(4);
    expect(u[slot.replacement].position).toBe(4);
    // 14 days from the handover; the replacement keeps the original's end.
    const end = new Date(HANDOVER.getTime() + 14 * 86_400_000).toISOString();
    expect(u[slot.received].warrantyEndsAt?.toISOString()).toBe(end);
    expect(u[slot.replacement].warrantyEndsAt?.toISOString()).toBe(end);
    expect(u[slot.ready].warrantyEndsAt).toBeNull();
    const paid = ws.orders.find((o) => o.ref === "WS-PAIDAAAA")!;
    expect(paid.received).toBe(2); // units 1 and 4 (the replacement is not a new unit)
    expect(paid.waiting).toBe(2);
    expect(ws.summary.paidUnits).toBe(4);
    expect(ws.summary.paidCents).toBe(120000);
    expect(ws.summary.awaitingPayment).toBe(1);
  });

  test("unitStatus is pure", () => {
    expect(unitStatus({ hasStock: false, receivedAt: null, distributedAt: null, replaced: false })).toBe("sourcing");
    expect(unitStatus({ hasStock: true, receivedAt: null, distributedAt: null, replaced: false })).toBe("ready");
    expect(unitStatus({ hasStock: true, receivedAt: HANDOVER, distributedAt: NOW, replaced: false })).toBe("distributed");
    expect(unitStatus({ hasStock: true, receivedAt: HANDOVER, distributedAt: NOW, replaced: true })).toBe("replaced");
  });
});

describe("a member edits their own unit details", () => {
  test("saves reference, notes and distribution date, audited by member with field names only", async () => {
    const r = await updateOwnUnit(db, viewer(orgA, memberA), { slotId: slot.received, studentRef: "Student 17", notes: "Handed over in class", distributedOn: "2026-12-20" }, NOW);
    expect(r).toEqual({ ok: true, changed: ["student_reference", "notes", "distributed_date"] });
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    const u = ws.units.find((x) => x.id === slot.received)!;
    expect(u.status).toBe("distributed");
    expect(u.studentRef).toBe("Student 17");
    const events = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "unit.updated"));
    expect(events).toHaveLength(1);
    expect(events[0].actorMemberId).toBe(memberA);
    expect(JSON.stringify(events[0].metadata)).not.toContain("Student 17");
    expect(JSON.stringify(events[0].metadata)).not.toContain("Handed over");
    // The owner's handover date is untouched.
    const [row] = await db.select({ d: s.accountSlots.deliveredAt }).from(s.accountSlots).where(eq(s.accountSlots.id, slot.received));
    expect(row.d?.toISOString()).toBe(HANDOVER.toISOString());
  });

  test("saving the same values again writes nothing", async () => {
    const r = await updateOwnUnit(db, viewer(orgA, memberA), { slotId: slot.received, studentRef: "Student 17", notes: "Handed over in class", distributedOn: "2026-12-20" }, NOW);
    expect(r).toEqual({ ok: true, changed: [] });
    const events = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "unit.updated"));
    expect(events).toHaveLength(1);
  });

  test("another organization's unit is refused, and so is a unit on an unpaid order", async () => {
    expect(await updateOwnUnit(db, viewer(orgB, memberB), { slotId: slot.received, notes: "x" }, NOW)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, viewer(orgA, memberA), { slotId: slot.otherOrg, notes: "x" }, NOW)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, viewer(orgA, memberA), { slotId: slot.unpaid, notes: "x" }, NOW)).toMatchObject({ ok: false });
    const [n] = await db.select().from(s.portalUnitNotes).where(eq(s.portalUnitNotes.slotId, slot.otherOrg));
    expect(n).toBeUndefined();
  });

  test("distribution dates must follow a real handover and not be in the future", async () => {
    const a = viewer(orgA, memberA);
    expect(await updateOwnUnit(db, a, { slotId: slot.ready, distributedOn: "2026-12-20" }, NOW)).toMatchObject({ ok: false, error: expect.stringContaining("handed over") });
    expect(await updateOwnUnit(db, a, { slotId: slot.received, distributedOn: "2026-12-18" }, NOW)).toMatchObject({ ok: false, error: expect.stringContaining("before") });
    expect(await updateOwnUnit(db, a, { slotId: slot.received, distributedOn: "2027-01-05" }, NOW)).toMatchObject({ ok: false, error: expect.stringContaining("future") });
    expect(await updateOwnUnit(db, a, { slotId: slot.received, distributedOn: "2026-02-31" }, NOW)).toMatchObject({ ok: false });
    // Notes on a unit still waiting for handover are fine.
    expect(await updateOwnUnit(db, a, { slotId: slot.ready, studentRef: "Reserved for Student 3" }, NOW)).toMatchObject({ ok: true });
  });

  test("length limits and a non-member role are refused", async () => {
    const a = viewer(orgA, memberA);
    expect(await updateOwnUnit(db, a, { slotId: slot.received, studentRef: "x".repeat(81) }, NOW)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, a, { slotId: slot.received, notes: "x".repeat(501) }, NOW)).toMatchObject({ ok: false });
    expect(await updateOwnUnit(db, { ...a, role: "viewer" }, { slotId: slot.received, notes: "y" }, NOW)).toMatchObject({ ok: false, error: "Not allowed." });
  });

  test("clearing the distribution date puts the unit back to received", async () => {
    const r = await updateOwnUnit(db, viewer(orgA, memberA), { slotId: slot.received, distributedOn: "" }, NOW);
    expect(r).toMatchObject({ ok: true, changed: ["distributed_date"] });
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    expect(ws.units.find((x) => x.id === slot.received)!.status).toBe("received");
  });
});

describe("co-branding", () => {
  test("stored brand is read, unknown values fall back", async () => {
    const ws = await portalWorkspace(db, viewer(orgA, memberA), NOW);
    expect(ws.brand).toEqual({ displayName: "Pilot Academy", accent: "emerald" });
    expect(brandFor({ accent: "url(javascript:x)", displayName: "  " }, "Biz")).toEqual({ displayName: "Biz", accent: "gold" });
    expect(brandStyle({ displayName: "x", accent: "gold" })).toEqual({});
    expect(Object.keys(brandStyle({ displayName: "x", accent: "rose" }))).toEqual(["--brand-gold"]);
  });

  test("the owner sets the look, audited; bad colours are refused", async () => {
    const [admin] = await db.insert(s.users).values({ email: "pw-admin@example.test", role: "admin" }).returning();
    expect(await setPartnerBrand(db, { partnerId: orgB, displayName: "Other Academy", accent: "neon", actorUserId: admin.id })).toMatchObject({ ok: false });
    expect(await setPartnerBrand(db, { partnerId: orgB, displayName: "Other Academy", accent: "sapphire", actorUserId: admin.id })).toEqual({ ok: true });
    const ws = await portalWorkspace(db, viewer(orgB, memberB), NOW);
    expect(ws.brand).toEqual({ displayName: "Other Academy", accent: "sapphire" });
    const ev = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "portal.brand_set"));
    expect(ev).toHaveLength(1);
    expect(ev[0].partnerId).toBe(orgB);
  });
});
