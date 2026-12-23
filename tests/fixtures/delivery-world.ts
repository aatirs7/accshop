import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import * as s from "@/lib/db/schema";
import { encryptCredential } from "@/lib/crypto/credentials";
import { buildStockPayload } from "@/lib/inventory/intake";
import { createPortalSession, resolvePortalSession, type PortalViewer } from "@/lib/portal/sessions";
import { FakeDiscord } from "./fake-discord";

/** Two made-up organizations with units, members and a made-up Discord server. */
export const HANDOVER = new Date("2026-12-19T15:00:00Z");
export const CAT = { main: "200000000000000010", overflow: "200000000000000011", other: "200000000000000012", loose: "200000000000000013" };
export const PERSON = { sam: "300000000000000501", kim: "300000000000000502", lee: "300000000000000503", helper: "300000000000000600" };

export const secretsOf = (n: string) => ({
  username: `made_up_user_${n}`,
  accountPassword: `Fake-Acct-${n}`,
  contact: `unit-${n}@example.test`,
  contactKind: "email" as const,
  codeMethod: "mailbox_password" as const,
  codeAccess: `Fake-Inbox-${n}`,
});
export const secretValues = (n: string) => {
  const v = secretsOf(n);
  return [v.username, v.accountPassword, v.contact, v.codeAccess];
};

export async function makeWorld(client = new PGlite()) {
  const db = drizzle(client, { schema: s }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const discord = new FakeDiscord();
  const [admin] = await db.insert(s.users).values({ email: "owner@example.test", role: "admin" }).returning();
  const [product] = await db.insert(s.products).values({ slug: "sample", name: "Sample Account", tierLabel: "S", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never).returning();
  const [supplier] = await db.insert(s.suppliers).values({ name: "Sample Supplier", defaultCostCents: 20000 } as never).returning();
  const org = async (businessName: string) => (await db.insert(s.partners).values({ businessName, status: "approved", portalEnabledAt: new Date() }).returning())[0].id;
  const orgA = await org("Sample Academy");
  const orgB = await org("Other Academy");
  const [server] = await db
    .insert(s.supportServers)
    .values({ guildId: discord.guild, name: "Made up server", mode: "off", ticketCategoryIds: [CAT.main, CAT.overflow, CAT.other], staffRoleIds: [discord.team], ticketPrefix: "ticket-" })
    .returning();

  const tokens: Record<string, string> = {};
  const member = async (partnerId: string, name: string): Promise<PortalViewer> => {
    const [m] = await db.insert(s.partnerMembers).values({ partnerId, email: `${name.toLowerCase()}@example.test`, displayName: name }).returning();
    const t = await createPortalSession(db, { memberId: m.id, partnerId, trusted: true, deviceLabel: "Test", method: "email_code", now: new Date() });
    tokens[name] = t.token;
    return (await resolvePortalSession(db, t.token))!;
  };
  const ana = await member(orgA, "Ana");
  const ben = await member(orgA, "Ben");
  const otto = await member(orgB, "Otto");

  let codes = 0;
  const order = async (partnerId: string, status = "paid") => {
    const [sale] = await db.insert(s.bulkSales).values({ coachName: "Org", accounts: 9, revenueCents: 9 * 30000, profitCents: 0, soldAt: HANDOVER, paymentStatus: status, createdAt: HANDOVER }).returning();
    await db.insert(s.bulkPaymentLinks).values({
      bulkSaleId: sale.id, orderCode: `WS-SAMPLE${++codes}`, token: `tok-${codes}`, partnerId, productId: product.id, quantity: 9, unitPriceCents: 30000,
      totalCents: 9 * 30000, expiresAt: new Date("2027-06-30T00:00:00Z"), paidAt: status === "paid" ? HANDOVER : null, createdAt: HANDOVER,
    });
    return sale.id;
  };
  const stock = async (n: string, over: Record<string, unknown> = {}) => {
    const id = `stock-${n}`;
    await db.insert(s.stockAccounts).values({ id, supplierId: supplier.id, productId: product.id, ...encryptCredential(buildStockPayload(secretsOf(n)), id), reviewStatus: "approved", contactKind: "email", codeMethod: "mailbox_password", unitCostCents: 20000, used: true, ...over });
    return id;
  };
  let position = 0;
  /** A unit handed over to its organization, with its own made-up account. */
  const unit = async (n: string, bulkSaleId: string, over: Partial<typeof s.accountSlots.$inferInsert> = {}) => {
    const [row] = await db.insert(s.accountSlots).values({ kind: "bulk", bulkSaleId, position: ++position, stockAccountId: await stock(n), deliveredAt: HANDOVER, ...over }).returning();
    return row.id;
  };

  discord.person(PERSON.sam, "sam.sample", { global_name: "Sam Sample" });
  discord.person(PERSON.kim, "kim.example", { global_name: "Kim Example" });
  discord.person(PERSON.lee, "lee.invented");
  discord.person(PERSON.helper, "team.helper", { roles: [discord.team] });
  for (const [k, id] of Object.entries(CAT)) discord.category(id, `${k} tickets`);
  await db.insert(s.partnerTicketCategories).values([
    { categoryId: CAT.main, serverId: server.id, partnerId: orgA },
    { categoryId: CAT.overflow, serverId: server.id, partnerId: orgA },
    { categoryId: CAT.other, serverId: server.id, partnerId: orgB },
  ]);
  const tickets = {
    sam: discord.ticket({ name: "ticket-sam", category: CAT.main, student: PERSON.sam }),
    kim: discord.ticket({ name: "ticket-kim", category: CAT.overflow, student: PERSON.kim }),
    other: discord.ticket({ name: "ticket-lee", category: CAT.other, student: PERSON.lee }),
  };
  return { db, discord, admin: admin.id, orgA, orgB, server, ana, ben, otto, tokens, order, stock, unit, tickets };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;

/** Every row of every table, as text. */
export async function dumpEverything(db: Database): Promise<string> {
  const out: unknown[] = [];
  for (const t of Object.values(s)) {
    if (t && typeof t === "object" && Symbol.for("drizzle:Name") in t) out.push(await db.select().from(t as never));
  }
  return JSON.stringify(out);
}

export async function sendRow(db: Database, id: string) {
  const [d] = await db.select().from(s.unitDistributions).where(eq(s.unitDistributions.id, id));
  return d;
}
