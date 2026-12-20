import { beforeAll, describe, expect, test, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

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
import { handoverStockOptions, previewViewer, recordVerifiedHandover, unitsAwaitingHandover } from "@/lib/portal/handover";
import { portalWorkspace } from "@/lib/portal/workspace";
import { updateOwnUnit } from "@/lib/portal/units";

let db: Database;
let orgA: string, orgB: string, productId: string, supplierId: string, adminId: string;
let paidSale: string, unpaidSale: string;
const slots: Record<string, string> = {};
const stock: string[] = [];
const DAY = new Date("2026-12-20T16:00:00Z");

async function sale(partnerId: string, code: string, status: string, qty: number) {
  const [b] = await db.insert(s.bulkSales).values({ coachName: "Org", accounts: qty, revenueCents: qty * 30000, profitCents: 0, soldAt: DAY, paymentStatus: status }).returning();
  await db.insert(s.bulkPaymentLinks).values({ bulkSaleId: b.id, orderCode: code, token: `t-${code}`, partnerId, productId, quantity: qty, unitPriceCents: 30000, totalCents: qty * 30000, expiresAt: new Date("2026-12-30T00:00:00Z"), paidAt: status === "paid" ? DAY : null });
  const rows = await db.insert(s.accountSlots).values(Array.from({ length: qty }, (_, i) => ({ kind: "bulk", bulkSaleId: b.id, position: i + 1 }))).returning();
  return { id: b.id, slots: rows.map((r) => r.id) };
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "ph-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [p] = await db.insert(s.products).values({ slug: "ph-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  productId = p.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Supplier", defaultCostCents: 20000 } as never).returning();
  supplierId = sup.id;
  orgA = (await db.insert(s.partners).values({ businessName: "Pilot Org", status: "approved" }).returning())[0].id;
  orgB = (await db.insert(s.partners).values({ businessName: "Other Org", status: "approved" }).returning())[0].id;
  for (let i = 0; i < 3; i++) {
    const [st] = await db
      .insert(s.stockAccounts)
      .values({ supplierId, productId, ciphertext: Buffer.from(`c${i}`), iv: Buffer.from("iv"), authTag: Buffer.from("t"), reviewStatus: "approved", fingerprint: `00${i}`, usernameHash: `u${i}`, contactHash: `c${i}` } as never)
      .returning();
    stock.push(st.id);
  }
  const paid = await sale(orgA, "WS-HANDAAAA", "paid", 2);
  const unpaid = await sale(orgA, "WS-HANDUNPD", "unpaid", 1);
  const other = await sale(orgB, "WS-HANDBBBB", "paid", 1);
  paidSale = paid.id;
  unpaidSale = unpaid.id;
  [slots.a1, slots.a2] = paid.slots;
  slots.unpaid = unpaid.slots[0];
  slots.b1 = other.slots[0];
}, 60_000);

describe("recording a verified handover", () => {
  test("lists only this partner's paid units still to hand over, with matching verified stock", async () => {
    const a = await unitsAwaitingHandover(db, orgA);
    expect(a.map((u) => u.slotId).sort()).toEqual([slots.a1, slots.a2].sort());
    const opts = await handoverStockOptions(db, [productId]);
    expect(opts).toHaveLength(3);
    expect(JSON.stringify(opts)).not.toContain("ciphertext");
  });

  test("assigns the stock and marks it delivered through the canonical steps, audited for the partner", async () => {
    const r = await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.a1, stockAccountId: stock[0], at: DAY, actorUserId: adminId, requestKey: "key-aaaaaaaa" });
    expect(r).toEqual({ ok: true, already: false });
    const [slot] = await db.select().from(s.accountSlots).where(eq(s.accountSlots.id, slots.a1));
    expect(slot.stockAccountId).toBe(stock[0]);
    expect(slot.deliveredAt?.toISOString()).toBe(DAY.toISOString());
    const [st] = await db.select({ used: s.stockAccounts.used }).from(s.stockAccounts).where(eq(s.stockAccounts.id, stock[0]));
    expect(st.used).toBe(true);
    const [{ n }] = await db.select({ n: count() }).from(s.stockAssignments).where(eq(s.stockAssignments.slotId, slots.a1));
    expect(Number(n)).toBe(1);
    const ev = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "unit.received"));
    expect(ev).toHaveLength(1);
    expect(ev[0].partnerId).toBe(orgA);
    // The partner now sees it received, with the warranty from that day.
    const ws = await portalWorkspace(db, (await previewViewer(db, orgA))!);
    const u = ws.units.find((x) => x.id === slots.a1)!;
    expect(u.status).toBe("received");
    expect(u.warrantyEndsAt?.toISOString()).toBe(new Date(DAY.getTime() + 14 * 86_400_000).toISOString());
  });

  test("doing it again is a no-op, with no second assignment or audit entry", async () => {
    const r = await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.a1, stockAccountId: stock[0], at: DAY, actorUserId: adminId, requestKey: "key-aaaaaaaa" });
    expect(r).toEqual({ ok: true, already: true });
    const ev = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "unit.received"));
    expect(ev).toHaveLength(1);
  });

  test("the same stock can't be handed over twice", async () => {
    const r = await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.a2, stockAccountId: stock[0], at: DAY, actorUserId: adminId });
    expect(r.ok).toBe(false);
  });

  test("unpaid orders, other partners' units and a missing stock pick are refused", async () => {
    expect(await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.unpaid, stockAccountId: stock[1], at: DAY, actorUserId: adminId })).toMatchObject({ ok: false, error: expect.stringContaining("isn't paid") });
    expect(await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.b1, stockAccountId: stock[1], at: DAY, actorUserId: adminId })).toMatchObject({ ok: false });
    expect(await recordVerifiedHandover(db, { partnerId: orgA, slotId: slots.a2, at: DAY, actorUserId: adminId })).toMatchObject({ ok: false, error: expect.stringContaining("Pick") });
    const [u] = await db.select({ st: s.accountSlots.stockAccountId }).from(s.accountSlots).where(eq(s.accountSlots.id, slots.unpaid));
    expect(u.st).toBeNull();
    void paidSale;
    void unpaidSale;
  });

  test("the admin preview reads the partner's view but can't edit", async () => {
    const v = (await previewViewer(db, orgA))!;
    const ws = await portalWorkspace(db, v);
    expect(ws.orders.map((o) => o.ref).sort()).toEqual(["WS-HANDAAAA", "WS-HANDUNPD"]);
    expect(await updateOwnUnit(db, v, { slotId: slots.a1, notes: "x" })).toMatchObject({ ok: false, error: "Not allowed." });
  });
});
