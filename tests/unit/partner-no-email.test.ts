import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { asc, count, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Every partner, email and product here is
// fictional. Nothing is emailed, no card is charged and no real record is read.
const h = vi.hoisted(() => {
  // A staff address that has never signed in: still refused as a partner email.
  process.env.ADMIN_EMAILS = "ne-staff-unsigned@example.test";
  return { db: null as unknown as Database, session: null as null | { user: { id: string; role: string } } };
});
const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/email/resend", () => ({ sendEmail }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
// The real requireAdmin runs; only the session it reads is pretend.
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  createPartnerAction,
  linkPartnerEmailAction,
  setPartnerPassword,
  updatePartnerSettings,
  approveApplication,
} from "@/actions/admin/partners";
import { wholesaleFormData } from "@/lib/wholesale/form-data";
import { confirmWholesalePayment, createWholesaleOrder, type Deps } from "@/lib/wholesale/store";
import { bulkSalesSummary, partnerVolumes } from "@/lib/db/queries/reporting";
import { resolveUnitPrice } from "@/lib/pricing";
import { referralDashboard } from "@/lib/db/queries/referrals";
import { partnerCanRefer } from "@/lib/partners/referral";

let db: Database;
let adminId: string, productId: string, existingPartnerId: string, existingCoachUserId: string, customerId: string;
const evidence: { check: string; expected: string; actual: string }[] = [];

function check(label: string, expected: number | string | boolean, actual: number | string | boolean) {
  evidence.push({ check: label, expected: String(expected), actual: String(actual) });
  expect(actual, label).toBe(expected);
}

const asAdmin = () => (h.session = { user: { id: adminId, role: "admin" } });
const form = (v: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, x] of Object.entries(v)) fd.set(k, x);
  return fd;
};
const nameOnly = (businessName: string) => form({ businessName, email: "" });
const partnerCount = async () => Number((await db.select({ n: count() }).from(s.partners))[0].n);
const userCount = async () => Number((await db.select({ n: count() }).from(s.users))[0].n);
const partnerRow = async (id: string) => (await db.select().from(s.partners).where(eq(s.partners.id, id)))[0];

// Pretend Blitz: a checkout is pending until the test pays it.
const paidCheckouts = new Map<string, number>();
const checkoutAmounts: number[] = [];
const deps: Deps = {
  appUrl: "https://accshopp.test",
  provider: {
    createCheckout: async (input) => {
      checkoutAmounts.push(input.totalCents);
      return { url: `https://pay.blitz.test/c/${input.orderCode}`, orderId: `bo_${input.orderCode}`, processor: "STRIPE", idempotencyKey: `${input.orderCode}a${input.totalCents}` };
    },
    getStatus: async (orderId) =>
      paidCheckouts.has(orderId)
        ? { status: "PAID", amountMinorUnits: paidCheckouts.get(orderId)!, currency: "USD" }
        : { status: "PENDING", amountMinorUnits: 0, currency: "USD" },
  },
};

async function makeLink(partnerId: string, quantity: number, unitPriceCents: number, key: string) {
  const r = await createWholesaleOrder(
    db,
    { partnerId, productId, quantity, unitPriceCents, expectedTotalCents: quantity * unitPriceCents, currency: "USD", buyerEmail: null, expiresInDays: 7, actorUserId: adminId, requestKey: key },
    deps,
  );
  if (!r.ok) throw new Error(r.error);
  return r.bulkSaleId;
}

/** Everything the money and history of a partner's link orders are made of. */
async function historySnapshot() {
  return JSON.stringify({
    sales: await db.select().from(s.bulkSales).orderBy(asc(s.bulkSales.id)),
    links: await db.select().from(s.bulkPaymentLinks).orderBy(asc(s.bulkPaymentLinks.bulkSaleId)),
    attempts: await db.select().from(s.bulkPaymentAttempts).orderBy(asc(s.bulkPaymentAttempts.id)),
    events: await db.select().from(s.bulkPaymentEvents).orderBy(asc(s.bulkPaymentEvents.id)),
    commissions: await db.select().from(s.commissions),
  });
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "ne-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "ne-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [coach] = await db.insert(s.users).values({ email: "ne.existing.coach@example.test", role: "partner" }).returning();
  existingCoachUserId = coach.id;
  const [pt] = await db.insert(s.partners).values({ userId: coach.id, businessName: "Existing Email Coach", status: "approved", commissionRateBps: 1000, referralCode: "NEEXIST" }).returning();
  existingPartnerId = pt.id;
  await db.insert(s.partnerPricingRules).values({ partnerId: pt.id, productId, minQty: 1, unitPriceCents: 30000 });
  const [c] = await db.insert(s.users).values({ email: "ne.shopper@example.test", name: "Fictional Shopper" }).returning();
  customerId = c.id;
  // A seeded demo user, so the Partners list's demo exclusion is really in force.
  await db.insert(s.users).values({ email: "demo.customer@example.com", name: "Demo Customer" });
  vi.spyOn(console, "error").mockImplementation(() => {});
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
  if (process.env.PARTNER_NO_EMAIL_OUT) {
    writeFileSync(process.env.PARTNER_NO_EMAIL_OUT, JSON.stringify(evidence, null, 1));
  }
});

let coachId = "";

describe("name-only partner (no contact email)", () => {
  test("a name-only create makes one approved partner and no user", async () => {
    asAdmin();
    const [pBefore, uBefore] = [await partnerCount(), await userCount()];
    // No email and no tick: the tick is only needed when an email is typed.
    const r = await createPartnerAction(nameOnly("  Fictional   Coach Northwind "));
    if (!r.ok) throw new Error(r.error);
    coachId = r.partnerId;
    check("name stored trimmed and single spaced", "Fictional Coach Northwind", r.businessName);
    const p = await partnerRow(coachId);
    check("status", "approved", p.status);
    check("approved date set", true, p.approvedAt instanceof Date);
    check("no user linked", "none", p.userId ?? "none");
    check("referral commission", "none", p.commissionRateBps == null ? "none" : String(p.commissionRateBps));
    check("referral code", "none", p.referralCode ?? "none");
    check("partners added", pBefore + 1, await partnerCount());
    check("users added (no login identity, no placeholder email)", uBefore, await userCount());
    const named = await db.select({ n: count() }).from(s.users).where(eq(s.users.name, "Fictional Coach Northwind"));
    check("no user carries the partner's name", 0, Number(named[0].n));
    const [log] = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, coachId));
    check("audit entry", "partner.created_by_admin", log.action);
    check("listed on the Partners page with a demo user on file", true, (await partnerVolumes()).some((x) => x.partnerId === coachId));
    check("existing partner still listed", true, (await partnerVolumes()).some((x) => x.partnerId === existingPartnerId));
  });

  test("an email typed without the tick, or a bad email, is still refused", async () => {
    asAdmin();
    const [pBefore, uBefore] = [await partnerCount(), await userCount()];
    check("email without the tick", false, (await createPartnerAction(form({ businessName: "Tickless Coach", email: "tickless@example.test" }))).ok);
    check("email without @", false, (await createPartnerAction(form({ businessName: "Bad Email Coach", email: "not-an-email", emailVerified: "on" }))).ok);
    check("spaces only name", false, (await createPartnerAction(nameOnly("   "))).ok);
    check("partners after refused forms", pBefore, await partnerCount());
    check("users after refused forms", uBefore, await userCount());
  });

  test("a repeated name is refused, whatever the case or spacing", async () => {
    asAdmin();
    const before = await partnerCount();
    for (const name of ["Fictional Coach Northwind", "fictional coach northwind", "  FICTIONAL   coach   NORTHWIND  ", "Fictional\tCoach Northwind"]) {
      const r = await createPartnerAction(nameOnly(name));
      check(`name-only repeat "${name}" refused`, false, r.ok);
      check(`name-only repeat "${name}" links the existing partner`, `/admin/partners/${coachId}`, !r.ok && r.existing ? r.existing.href : "none");
    }
    const withEmail = await createPartnerAction(form({ businessName: "fictional coach NORTHWIND", email: "new.person@example.test", emailVerified: "on" }));
    check("same name with an email refused", false, withEmail.ok);
    const existingName = await createPartnerAction(nameOnly("existing email coach"));
    check("name of an existing email partner refused", false, existingName.ok);
    check("partners after repeats", before, await partnerCount());
  });

  test("several distinct email-less organizations coexist", async () => {
    asAdmin();
    const ids: string[] = [];
    for (const name of ["Fictional Coach Alder", "Fictional Coach Birch", "Fictional Coach Cedar"]) {
      const r = await createPartnerAction(nameOnly(name));
      if (!r.ok) throw new Error(r.error);
      ids.push(r.partnerId);
    }
    check("three new partners, distinct ids", 3, new Set(ids).size);
    const rows = await Promise.all(ids.map(partnerRow));
    check("none has a user", true, rows.every((r) => r.userId == null));
    check("all approved", true, rows.every((r) => r.status === "approved"));
  });

  test("an existing customer, partner or staff email is refused and nothing is merged", async () => {
    asAdmin();
    const [pBefore, uBefore] = [await partnerCount(), await userCount()];
    const shopper = await createPartnerAction(form({ businessName: "Shopper Wholesale", email: " NE.Shopper@Example.test ", emailVerified: "on" }));
    check("customer email refused", false, shopper.ok);
    check("links the existing customer", `/admin/customers/${customerId}`, !shopper.ok && shopper.existing ? shopper.existing.href : "none");
    const staff = await createPartnerAction(form({ businessName: "Staff Wholesale", email: "ne-admin@example.test", emailVerified: "on" }));
    check("staff account email refused", true, !staff.ok && staff.error.includes("staff"));
    const unsigned = await createPartnerAction(form({ businessName: "Unsigned Staff Wholesale", email: "NE-Staff-Unsigned@example.test", emailVerified: "on" }));
    check("staff email with no account yet refused", true, !unsigned.ok && unsigned.error.includes("staff"));
    const coach = await createPartnerAction(form({ businessName: "Other Name", email: "ne.existing.coach@example.test", emailVerified: "on" }));
    check("existing partner email refused", `/admin/partners/${existingPartnerId}`, !coach.ok && coach.existing ? coach.existing.href : "none");
    const [u] = await db.select().from(s.users).where(eq(s.users.id, customerId));
    check("customer role unchanged", "customer", u.role);
    check("partners after refusals", pBefore, await partnerCount());
    check("users after refusals", uBefore, await userCount());
  });

  test("a name-only partner has no login, portal, pricing, referral or commission path", async () => {
    asAdmin();
    const uBefore = await userCount();
    // Partner pricing and the partner portal are found only through a user id.
    const price = await resolveUnitPrice(customerId, productId, 5);
    check("a customer gets retail, not the name-only partner", "retail", price.source);
    check("no partner attributed to the customer's price", "none", price.partnerId ?? "none");
    const portal = await referralDashboard(customerId);
    check("referral portal for a customer", false, portal.isReferrer);
    // Referral attribution (typed code and ?ref= link) goes through this check.
    check("name-only partner can refer a buyer", false, partnerCanRefer(null, customerId));
    check("email partner can still refer a buyer", true, partnerCanRefer(existingCoachUserId, customerId));
    check("nobody refers themselves", false, partnerCanRefer(customerId, customerId));
    const pw = await setPartnerPassword(coachId, "secret-fixture-pw");
    check("set password refused", false, pw.ok);
    const comm = await updatePartnerSettings(coachId, { commissionRateBps: 1500, status: "approved" });
    check("referral commission refused", false, comm.ok);
    check("commission still none", "none", String((await partnerRow(coachId)).commissionRateBps ?? "none"));
    check("suspend still works", true, (await updatePartnerSettings(coachId, { commissionRateBps: null, status: "suspended" })).ok);
    check("reinstate still works", true, (await updatePartnerSettings(coachId, { commissionRateBps: null, status: "approved" })).ok);
    check("users unchanged by any of this", uBefore, await userCount());
    const tokens = await db.select({ n: count() }).from(s.verificationTokens);
    check("no sign in links made", 0, Number(tokens[0].n));
  });

  test("it is in the Create payment link picker", async () => {
    const fd = await wholesaleFormData();
    check("name-only partner in the picker", true, fd.partners.some((p) => p.id === coachId));
    check("existing email partner still in the picker", true, fd.partners.some((p) => p.id === existingPartnerId));
  });

  let paidSaleId = "";
  let unpaidSaleId = "";
  test("an exact price and quantity link locks its total, earns no commission, and counts only once paid", async () => {
    asAdmin();
    const revenueBefore = await bulkSalesSummary();
    checkoutAmounts.length = 0;
    unpaidSaleId = await makeLink(coachId, 4, 27500, "ne-req-1-fixture");
    const [link] = await db.select().from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.bulkSaleId, unpaidSaleId));
    check("link belongs to the name-only partner", coachId, link.partnerId);
    check("locked total is 4 x $275.00", 110000, link.totalCents);
    check("amount asked of the processor", 110000, checkoutAmounts[0]);
    const [sale] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, unpaidSaleId));
    check("bulk order named after the partner", "Fictional Coach Northwind", sale.coachName);
    check("bulk order unpaid", "unpaid", String(sale.paymentStatus));
    const wrong = await createWholesaleOrder(
      db,
      { partnerId: coachId, productId, quantity: 4, unitPriceCents: 27500, expectedTotalCents: 100000, currency: "USD", buyerEmail: null, expiresInDays: 7, actorUserId: adminId, requestKey: "ne-req-2-fixture" },
      deps,
    );
    check("a total that is not quantity times unit price is refused", false, wrong.ok);
    const revenueUnpaid = await bulkSalesSummary();
    check("unpaid link adds no revenue", revenueBefore.revenueCents, revenueUnpaid.revenueCents);
    check("unpaid link adds no counted sale", revenueBefore.saleCount, revenueUnpaid.saleCount);

    // A second link that the pretend processor reports paid, exactly.
    paidSaleId = await makeLink(coachId, 2, 30000, "ne-req-3-fixture");
    const [paidLink] = await db.select().from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.bulkSaleId, paidSaleId));
    const [attempt] = await db.select().from(s.bulkPaymentAttempts).where(eq(s.bulkPaymentAttempts.bulkSaleId, paidSaleId));
    paidCheckouts.set(attempt.blitzOrderId, paidLink.totalCents);
    const settled = await confirmWholesalePayment(db, paidSaleId, deps);
    check("exact payment settles", "paid", "kind" in settled ? settled.kind : "none");
    const revenuePaid = await bulkSalesSummary();
    check("paid link counts its exact total", revenueBefore.revenueCents + 60000, revenuePaid.revenueCents);
    check("still only the paid one counted", revenueBefore.saleCount + 1, revenuePaid.saleCount);
    check("partner commissions", 0, Number((await db.select({ n: count() }).from(s.commissions))[0].n));
    check("affiliate commissions", 0, Number((await db.select({ n: count() }).from(s.affiliateCommissions))[0].n));
  });

  test("a buyer email on a payment link grants no partner access", async () => {
    asAdmin();
    const uBefore = await userCount();
    const r = await createWholesaleOrder(
      db,
      { partnerId: coachId, productId, quantity: 1, unitPriceCents: 26000, expectedTotalCents: 26000, currency: "USD", buyerEmail: "Coach.Buyer@Example.test", expiresInDays: 7, actorUserId: adminId, requestKey: "ne-req-4-fixture" },
      deps,
    );
    check("link with a buyer email made", true, r.ok);
    check("no user made from the buyer email", uBefore, await userCount());
    check("partner still has no user", "none", (await partnerRow(coachId)).userId ?? "none");
    const tokens = await db.select({ n: count() }).from(s.verificationTokens);
    check("no sign in link made", 0, Number(tokens[0].n));
  });

  test("a verified contact email can be linked later, same partner, history untouched", async () => {
    asAdmin();
    const history = await historySnapshot();
    const revenue = JSON.stringify(await bulkSalesSummary());
    const [pBefore, uBefore] = [await partnerCount(), await userCount()];
    const link = (email: string, tick = true) =>
      linkPartnerEmailAction(form({ partnerId: coachId, email, ...(tick ? { emailVerified: "on" } : {}) }));

    check("no tick refused", false, (await link("northwind.contact@example.test", false)).ok);
    check("bad email refused", false, (await link("northwind at example")).ok);
    const cust = await link("NE.SHOPPER@example.test");
    check("customer email refused, not merged", `/admin/customers/${customerId}`, !cust.ok && cust.existing ? cust.existing.href : "none");
    const staff = await link("ne-admin@example.test");
    check("staff email refused", true, !staff.ok && staff.error.includes("staff"));
    const unsigned = await link("ne-staff-unsigned@example.test");
    check("staff email with no account yet refused", true, !unsigned.ok && unsigned.error.includes("staff"));
    const other = await link("ne.existing.coach@example.test");
    check("another partner's email refused", `/admin/partners/${existingPartnerId}`, !other.ok && other.existing ? other.existing.href : "none");
    check("users after refused links", uBefore, await userCount());
    check("still no user on the partner", "none", (await partnerRow(coachId)).userId ?? "none");

    h.session = { user: { id: customerId, role: "customer" } };
    let refusedForCustomer = "linked";
    try {
      await link("northwind.contact@example.test");
    } catch (e) {
      refusedForCustomer = e instanceof Error && e.message.includes("404") ? "not found" : String(e);
    }
    check("a non-admin can't link an email", "not found", refusedForCustomer);
    asAdmin();

    const ok = await link("  Northwind.Contact@Example.TEST ");
    if (!ok.ok) throw new Error(ok.error);
    check("same partner id", coachId, ok.partnerId);
    const p = (await db.query.partners.findFirst({ where: eq(s.partners.id, coachId), with: { user: true } }))!;
    check("email stored trimmed and lowercased", "northwind.contact@example.test", p.user?.email ?? "none");
    check("user role", "partner", p.user?.role ?? "none");
    check("no password set", true, p.user?.passwordHash == null);
    check("name unchanged", "Fictional Coach Northwind", p.businessName);
    check("still no commission", "none", String(p.commissionRateBps ?? "none"));
    check("still no referral code", "none", p.referralCode ?? "none");
    check("no new organization", pBefore, await partnerCount());
    check("exactly one user added", uBefore + 1, await userCount());
    check("payment links, payments and events unchanged", history, await historySnapshot());
    check("revenue unchanged", revenue, JSON.stringify(await bulkSalesSummary()));
    const [log] = await db.select().from(s.auditLogs).where(eq(s.auditLogs.action, "partner.contact_email_linked"));
    check("audit entry for the link", coachId, log?.entityId ?? "none");
    check("no email in the audit metadata", false, JSON.stringify(log?.metadata ?? null).includes("northwind.contact"));
    check("linking again refused", false, (await link("second.contact@example.test")).ok);
    check("its email now blocks a new partner", false, (await createPartnerAction(form({ businessName: "Fresh Name", email: "northwind.contact@example.test", emailVerified: "on" }))).ok);
    check("still in the picker", true, (await wholesaleFormData()).partners.some((x) => x.id === coachId));
  });

  test("existing partners and the application approval flow are unchanged", async () => {
    asAdmin();
    const price = await resolveUnitPrice(existingCoachUserId, productId, 3);
    check("existing partner still gets partner pricing", "partner", price.source);
    check("existing partner price", 30000, price.unitPriceCents);
    check("existing partner portal", true, (await referralDashboard(existingCoachUserId)).isReferrer);
    const ex = await partnerRow(existingPartnerId);
    check("existing partner user kept", existingCoachUserId, ex.userId ?? "none");
    check("existing partner commission kept", 1000, ex.commissionRateBps ?? 0);
    check("existing partner commission can still be set", true, (await updatePartnerSettings(existingPartnerId, { commissionRateBps: 1200, status: "approved" })).ok);
    const [app] = await db
      .insert(s.partnerApplications)
      .values({ name: "Applicant Person", email: "NE.Applicant@Example.test", tiktokHandle: "@fictional_ne_applicant" })
      .returning();
    check("approve an application", true, (await approveApplication(app.id, null)).ok);
    const u = (await db.query.users.findFirst({ where: eq(s.users.email, "ne.applicant@example.test") }))!;
    const p = (await db.query.partners.findFirst({ where: eq(s.partners.userId, u.id) }))!;
    check("approved partner from application", "approved", p.status);
    check("application partner has a user", u.id, p.userId ?? "none");
    check("application partner gets a referral code as before", true, Boolean(p.referralCode));
    check("approval email still sent as before", 1, sendEmail.mock.calls.length);
    sendEmail.mockClear();
  });
});
