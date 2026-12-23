import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";
import { runTool } from "@/lib/connector/tools";
import { newSecret, hash, type Group } from "@/lib/connector/rules";
import { setSwitch, type Grant } from "@/lib/connector/store";

/** An invented shop for the connector's groups. Every private column holds its own marker, so a leak names itself. */
export const PRIVATE = {
  buyerEmail: "sentinel-buyer@example.test",
  namelessEmail: "sentinel-nameless@example.test",
  emailAsName: "sentinel-as-name@example.test",
  adminNotes: "sentinel-admin-notes",
  manualNotes: "sentinel-manual-notes",
  bulkNotes: "sentinel-bulk-notes",
  partnerNotes: "sentinel-partner-notes",
  claimReason: "sentinel-claim-reason",
  claimNotes: "sentinel-claim-notes",
  payToken: "sentinel-pay-token",
  provider: "sentinel-provider-ref",
  zelle: "sentinel-zelle-ref",
  linkEmail: "sentinel-link-buyer@example.test",
  recipient: "sentinel-recipient",
  supplierToken: "sentinel-supplier-token",
  supplierContact: "sentinel-supplier-contact",
  supplierNotes: "sentinel-supplier-notes",
  finger: "sentinel-fingerprint",
  hashU: "sentinel-username-hash",
  reject: "sentinel-reject-reason",
  poNotes: "sentinel-po-notes",
};

/** The migrations run once per test file; each shop starts from a copy of the result. */
let blank: Promise<File | Blob> | undefined;
async function emptyShop() {
  const pg = new PGlite();
  await migrate(drizzle(pg) as never, { migrationsFolder: "drizzle" });
  const copy = await pg.dumpDataDir("none");
  await pg.close();
  return copy;
}

export async function makeShop(share: (db: Database) => void) {
  const db = drizzle(new PGlite({ loadDataDir: await (blank ??= emptyShop()) }), { schema: s }) as unknown as Database;
  share(db);
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  let n = 0;
  const person = async (email: string, name: string | null, role: "admin" | "customer" | "partner" = "customer") => (await db.insert(s.users).values({ email, name, role }).returning())[0].id;
  const owner = await person("owner@example.test", "Owner", "admin");
  await db.insert(s.sessions).values({ sessionToken: "sess", userId: owner, expires: new Date(now.getTime() + 90 * 86_400_000) });
  await setSwitch(db, owner, true, now);
  const [product] = await db.insert(s.products).values({ slug: "p", name: "Starter account", tierLabel: "T", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  const [supplier] = await db.insert(s.suppliers).values({ name: "Fictional supplier", defaultCostCents: 21000, contactHandle: PRIVATE.supplierContact, notes: PRIVATE.supplierNotes, accessToken: PRIVATE.supplierToken }).returning();
  const [partner] = await db.insert(s.partners).values({ businessName: "Invented Academy", notes: PRIVATE.partnerNotes, referralCode: "INVENTED" }).returning();
  const buyer = await person(PRIVATE.buyerEmail, "Jamie Fields");
  const nameless = await person(PRIVATE.namelessEmail, null);

  const stock = async (over: Partial<typeof s.stockAccounts.$inferInsert> = {}) => {
    const secret = Buffer.from("sentinel-cipher");
    const [r] = await db
      .insert(s.stockAccounts)
      .values({ supplierId: supplier.id, productId: product.id, ciphertext: secret, iv: secret, authTag: secret, reviewStatus: "approved", unitCostCents: 21000, fingerprint: PRIVATE.finger, usernameHash: `${PRIVATE.hashU}-${++n}`, rejectionReason: PRIVATE.reject, ...over })
      .returning({ id: s.stockAccounts.id });
    return r.id;
  };
  /** A paid site order with one account row per unit, as paying makes them. */
  const siteOrder = async (over: Partial<typeof s.orders.$inferInsert> = {}, user = buyer) => {
    const quantity = over.quantity ?? 1;
    const [o] = await db
      .insert(s.orders)
      .values({ orderCode: `ACC-T${++n}`, userId: user, productId: product.id, quantity, unitPriceCents: 55000, totalCents: 55000 * quantity, paymentMethod: "zelle", paymentStatus: "paid", paidAt: now, adminNotes: PRIVATE.adminNotes, zelleReference: PRIVATE.zelle, ...over })
      .returning();
    const ds = await db.insert(s.deliverables).values(Array.from({ length: quantity }, () => ({ orderId: o.id, status: "pending" as const }))).returning();
    await db.insert(s.saleSources).values({ orderId: o.id });
    return { id: o.id, code: o.orderCode, accounts: ds.map((d) => d.id) };
  };
  const manual = async (over: Partial<typeof s.manualOrders.$inferInsert> = {}, slots = 0) => {
    const [m] = await db.insert(s.manualOrders).values({ customerName: "Robin Hale", amountCents: 50000, accounts: 1, soldAt: now, notes: PRIVATE.manualNotes, ...over }).returning();
    await db.insert(s.saleSources).values({ manualOrderId: m.id });
    const ss = slots ? await db.insert(s.accountSlots).values(Array.from({ length: slots }, (_, i) => ({ kind: "manual", manualOrderId: m.id, position: i + 1, recipient: PRIVATE.recipient }))).returning() : [];
    return { id: m.id, slots: ss.map((x) => x.id) };
  };
  const bulk = async (over: Partial<typeof s.bulkSales.$inferInsert> = {}, slots = 0) => {
    const [b] = await db.insert(s.bulkSales).values({ coachName: "Harbor Course", accounts: 2, revenueCents: 70000, profitCents: 28000, soldAt: now, notes: PRIVATE.bulkNotes, ...over }).returning();
    await db.insert(s.saleSources).values({ bulkSaleId: b.id });
    const ss = slots ? await db.insert(s.accountSlots).values(Array.from({ length: slots }, (_, i) => ({ kind: "bulk", bulkSaleId: b.id, position: i + 1, recipient: PRIVATE.recipient }))).returning() : [];
    return { id: b.id, slots: ss.map((x) => x.id) };
  };
  const link = async (status: "paid" | "unpaid", quantity = 3) => {
    const b = await bulk({ coachName: "Invented Academy", accounts: quantity, revenueCents: quantity * 30000, profitCents: 0, paymentStatus: status }, quantity);
    await db.insert(s.bulkPaymentLinks).values({ bulkSaleId: b.id, orderCode: `WS-T${++n}`, token: `${PRIVATE.payToken}-${n}`, partnerId: partner.id, productId: product.id, quantity, unitPriceCents: 30000, totalCents: quantity * 30000, buyerEmail: PRIVATE.linkEmail, providerReference: PRIVATE.provider, expiresAt: new Date(now.getTime() + 2 * 86_400_000), paidAt: status === "paid" ? now : null });
    return b;
  };
  /** A connected app, with exactly these rights. */
  const grant = async (groups: Group[], write = false): Promise<Grant> => {
    const [g] = await db
      .insert(s.connectorGrants)
      .values({ userId: owner, appId: "app", appName: "ChatGPT", resource: "r", write, groups, accessHash: hash(newSecret("accshopp_at")), refreshHash: hash(newSecret("accshopp_rt")), accessExpiresAt: new Date(now.getTime() + 3600_000), refreshExpiresAt: new Date(now.getTime() + 86_400_000) })
      .returning();
    return { id: g.id, userId: owner, app: g.appName, write, groups };
  };
  const caller =
    (g: Grant) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (name: string, args: unknown = {}, at = new Date()): Promise<any> =>
      runTool(db, g, name, args, at);

  /** Every row of every table except the ones named, so "nothing else changed" means all of it. */
  const dump = async (skip: string[] = []) => {
    const tables = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows as { tablename: string }[];
    const out: Record<string, string> = {};
    for (const { tablename: t } of tables) {
      if (skip.includes(t)) continue;
      const r = await db.execute(sql.raw(`select coalesce(string_agg(x::text, '|' order by x::text), '') as v from "${t}" x`));
      out[t] = createHash("sha256").update(String((r.rows[0] as { v: string }).v)).digest("hex");
    }
    return out;
  };
  return { db, now, ago, owner, buyer, nameless, person, product, supplier, partner, stock, siteOrder, manual, bulk, link, grant, caller, dump };
}
export type Shop = Awaited<ReturnType<typeof makeShop>>;
