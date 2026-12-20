import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Isolated in-memory database and a pretend card processor. Nothing is charged.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  process.env.PARTNER_PORTAL_CHECKOUT = "on";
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
import { env } from "@/lib/env";
import { placePortalOrder, portalCatalog, portalQuote, priceFor, splitAvailability } from "@/lib/portal/checkout";
import type { Deps } from "@/lib/wholesale/store";
import type { PortalViewer } from "@/lib/portal/sessions";

let db: Database;
let orgA: string, orgB: string, suspended: string, productId: string, otherProduct: string, supplierId: string;
let memberA: string, memberA2: string, memberB: string;
let checkouts = 0;
const deps: Deps = {
  appUrl: "https://shop.example.test",
  provider: {
    createCheckout: async () => {
      checkouts++;
      return { orderId: `blitz-${checkouts}`, url: `https://pay.example.test/${checkouts}`, processor: "test", idempotencyKey: `k${checkouts}` };
    },
    getStatus: async () => ({ status: "PENDING" }) as never,
  },
} as unknown as Deps;

const viewer = (partnerId: string, memberId: string, role = "member"): PortalViewer => ({
  sessionId: "sess",
  memberId,
  partnerId,
  displayName: "Member",
  businessName: "Org",
  role,
  trusted: true,
});
const key = (n: number) => `testkey${String(n).padStart(12, "0")}`;

async function addStock(n: number, product = productId, review = "approved") {
  for (let i = 0; i < n; i++) {
    await db.insert(s.stockAccounts).values({
      supplierId,
      productId: product,
      ciphertext: Buffer.from(`c${Math.random()}`),
      iv: Buffer.from("iv"),
      authTag: Buffer.from("t"),
      reviewStatus: review,
      usernameHash: `u${Math.random()}`,
      contactHash: `c${Math.random()}`,
    } as never);
  }
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [p] = await db.insert(s.products).values({ slug: "pc-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  const [p2] = await db.insert(s.products).values({ slug: "pc-p2", name: "250K Account", tierLabel: "250K", followerMin: 0, retailPriceCents: 90000, costCents: 30000 } as never).returning();
  productId = p.id;
  otherProduct = p2.id;
  const [sup] = await db.insert(s.suppliers).values({ name: "Supplier", defaultCostCents: 20000 } as never).returning();
  supplierId = sup.id;
  const [a] = await db.insert(s.partners).values({ businessName: "Pilot Org", status: "approved", commissionRateBps: 1000, referralCode: "PILOT" }).returning();
  const [b] = await db.insert(s.partners).values({ businessName: "Other Org", status: "approved" }).returning();
  const [x] = await db.insert(s.partners).values({ businessName: "Paused Org", status: "suspended" }).returning();
  orgA = a.id;
  orgB = b.id;
  suspended = x.id;
  // Org A: $300 each, $280 each from 10. Org B: only the 250K product.
  await db.insert(s.partnerPricingRules).values([
    { partnerId: orgA, productId, minQty: 1, unitPriceCents: 30000 },
    { partnerId: orgA, productId, minQty: 10, unitPriceCents: 28000 },
    { partnerId: orgB, productId: otherProduct, minQty: 5, unitPriceCents: 60000 },
    { partnerId: suspended, productId, minQty: 1, unitPriceCents: 1000 },
  ]);
  const m = async (partnerId: string, email: string) => (await db.insert(s.partnerMembers).values({ partnerId, email, displayName: email }).returning())[0].id;
  memberA = await m(orgA, "a1@example.test");
  memberA2 = await m(orgA, "a2@example.test");
  memberB = await m(orgB, "b1@example.test");
  await addStock(3);
  await addStock(2, productId, "pending"); // not verified: never counted as ready
}, 60_000);

beforeEach(() => {
  env.PARTNER_PORTAL = "on";
  env.PARTNER_PORTAL_CHECKOUT = "on";
});

describe("prices and availability", () => {
  test("highest tier at or under the quantity wins", () => {
    const tiers = [
      { minQty: 1, unitPriceCents: 30000 },
      { minQty: 10, unitPriceCents: 28000 },
    ];
    expect(priceFor(tiers, 1)).toBe(30000);
    expect(priceFor(tiers, 9)).toBe(30000);
    expect(priceFor(tiers, 10)).toBe(28000);
    expect(priceFor([{ minQty: 5, unitPriceCents: 1 }], 4)).toBeNull();
    expect(splitAvailability(5, 3)).toEqual({ fromStock: 3, toSource: 2 });
    expect(splitAvailability(2, 3)).toEqual({ fromStock: 2, toSource: 0 });
  });

  test("each organization sees only its own approved products; a suspended one sees none", async () => {
    const a = await portalCatalog(db, viewer(orgA, memberA));
    expect(a.map((i) => i.name)).toEqual(["100K Account"]);
    expect(a[0].ready).toBe(3);
    const b = await portalCatalog(db, viewer(orgB, memberB));
    expect(b.map((i) => i.name)).toEqual(["250K Account"]);
    expect(await portalCatalog(db, viewer(suspended, memberB))).toEqual([]);
  });

  test("quotes come from the server's prices, with ready and to-source split", async () => {
    const q = await portalQuote(db, viewer(orgA, memberA), productId, 12);
    expect(q).toMatchObject({ ok: true, quote: { unitPriceCents: 28000, totalCents: 336000, readyNow: 3, toSource: 9 } });
    expect(await portalQuote(db, viewer(orgB, memberB), otherProduct, 4)).toMatchObject({ ok: false, error: expect.stringContaining("starts at 5") });
    expect(await portalQuote(db, viewer(orgB, memberB), productId, 4)).toMatchObject({ ok: false });
    expect(await portalQuote(db, viewer(orgA, memberA), productId, 0)).toMatchObject({ ok: false });
    expect(await portalQuote(db, viewer(orgA, memberA), productId, 2.5)).toMatchObject({ ok: false });
  });
});

describe("placing an order", () => {
  test("refused while the checkout switch is off", async () => {
    env.PARTNER_PORTAL_CHECKOUT = "";
    const r = await placePortalOrder(db, viewer(orgA, memberA), { productId, quantity: 1, expectedTotalCents: 30000, requestKey: key(1), acknowledged: false }, deps);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("isn't switched on") });
  });

  test("a total that no longer matches is refused, and no checkout is opened", async () => {
    const before = checkouts;
    const r = await placePortalOrder(db, viewer(orgA, memberA), { productId, quantity: 10, expectedTotalCents: 300000, requestKey: key(2), acknowledged: true }, deps);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("price changed") });
    expect(checkouts).toBe(before);
  });

  test("a backorder needs the member's acknowledgement", async () => {
    const r = await placePortalOrder(db, viewer(orgA, memberA), { productId, quantity: 5, expectedTotalCents: 150000, requestKey: key(3), acknowledged: false }, deps);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("sourced") });
  });

  test("an order is made by the canonical payment link code at the approved price, unpaid, audited, nothing reserved", async () => {
    const r = await placePortalOrder(db, viewer(orgA, memberA), { productId, quantity: 5, expectedTotalCents: 150000, requestKey: key(4), acknowledged: true }, deps);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const [link] = await db.select().from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.orderCode, r.orderCode));
    expect(link).toMatchObject({ partnerId: orgA, quantity: 5, unitPriceCents: 30000, totalCents: 150000, buyerEmail: null });
    expect(r.payPath).toBe(`/pay/w/${link.token}`);
    const [sale] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, link.bulkSaleId));
    expect(sale.paymentStatus).toBe("unpaid");
    const slots = await db.select().from(s.accountSlots).where(eq(s.accountSlots.bulkSaleId, sale.id));
    expect(slots).toHaveLength(5);
    expect(slots.every((x) => x.stockAccountId === null)).toBe(true);
    const ev = await db.select().from(s.portalAuditEvents).where(eq(s.portalAuditEvents.action, "order.placed"));
    expect(ev).toHaveLength(1);
    expect(ev[0].actorMemberId).toBe(memberA);
    // No commission on a wholesale purchase, even though the partner has a rate and a code.
    const [{ n }] = await db.select({ n: count() }).from(s.commissions);
    expect(Number(n)).toBe(0);
  });

  test("a double click or retry returns the same order; another member's same key is a new order", async () => {
    const input = { productId, quantity: 1, expectedTotalCents: 30000, requestKey: key(5), acknowledged: false };
    const [a, b] = await Promise.all([placePortalOrder(db, viewer(orgA, memberA), input, deps), placePortalOrder(db, viewer(orgA, memberA), input, deps)]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.orderCode).toBe(b.orderCode);
    const again = await placePortalOrder(db, viewer(orgA, memberA), input, deps);
    expect(again).toMatchObject({ ok: true, orderCode: a.orderCode, already: true });
    const other = await placePortalOrder(db, viewer(orgA, memberA2), input, deps);
    expect(other.ok && other.orderCode !== a.orderCode).toBe(true);
    const links = await db.select().from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.partnerId, orgA));
    expect(links.filter((l) => l.quantity === 1)).toHaveLength(2);
  });

  test("bad keys, other organizations' products and non-member roles are refused", async () => {
    expect(await placePortalOrder(db, viewer(orgA, memberA), { productId, quantity: 1, expectedTotalCents: 30000, requestKey: "short", acknowledged: false }, deps)).toMatchObject({ ok: false });
    expect(await placePortalOrder(db, viewer(orgB, memberB), { productId, quantity: 1, expectedTotalCents: 30000, requestKey: key(6), acknowledged: false }, deps)).toMatchObject({ ok: false });
    expect(await placePortalOrder(db, viewer(orgA, memberA, "viewer"), { productId, quantity: 1, expectedTotalCents: 30000, requestKey: key(7), acknowledged: false }, deps)).toMatchObject({ ok: false, error: "Not allowed." });
  });
});
