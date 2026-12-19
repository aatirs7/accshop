import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// One isolated in-memory database. Every partner, email and product here is
// fictional. Nothing is emailed, no card is charged and no real record is read.
const h = vi.hoisted(() => ({ db: null as unknown as Database, session: null as null | { user: { id: string; role: string } } }));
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
import { createPartnerAction, addPricingRule, updatePartnerSettings, approveApplication } from "@/actions/admin/partners";
import { wholesaleFormData } from "@/lib/wholesale/form-data";
import { createWholesaleOrder, type Deps } from "@/lib/wholesale/store";
import { partnerVolumes } from "@/lib/db/queries/reporting";

let db: Database;
let adminId: string, productId: string, existingPartnerId: string, customerId: string;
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
const valid = (over: Record<string, string> = {}) => form({ businessName: "Fictional Wholesale Coach", email: "fict.coach@example.test", emailVerified: "on", ...over });
const partnerCount = async () => Number((await db.select({ n: count() }).from(s.partners))[0].n);
const userCount = async () => Number((await db.select({ n: count() }).from(s.users))[0].n);

let checkoutAmounts: number[] = [];
const deps: Deps = {
  appUrl: "https://accshopp.test",
  provider: {
    createCheckout: async (input) => {
      checkoutAmounts.push(input.totalCents);
      return { url: `https://pay.blitz.test/c/${input.orderCode}`, orderId: `bo_${input.orderCode}`, processor: "STRIPE", idempotencyKey: `${input.orderCode}a${input.totalCents}` };
    },
    getStatus: async () => ({ status: "PENDING", amountMinorUnits: 0, currency: "USD" }),
  },
};

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const [a] = await db.insert(s.users).values({ email: "cp-admin@example.test", role: "admin" }).returning();
  adminId = a.id;
  const [p] = await db
    .insert(s.products)
    .values({ slug: "cp-p", name: "100K Account", tierLabel: "100K", followerMin: 0, retailPriceCents: 50000, costCents: 18000 } as never)
    .returning();
  productId = p.id;
  const [coach] = await db.insert(s.users).values({ email: "existing.coach@example.test", role: "partner" }).returning();
  const [pt] = await db.insert(s.partners).values({ userId: coach.id, businessName: "Existing Coach Co", status: "approved", commissionRateBps: 1000, referralCode: "CPEXIST" }).returning();
  existingPartnerId = pt.id;
  const [c] = await db.insert(s.users).values({ email: "shopper@example.test", name: "Fictional Shopper" }).returning();
  customerId = c.id;
  vi.spyOn(console, "error").mockImplementation(() => {});
}, 60000);

afterAll(() => {
  expect(sendEmail).not.toHaveBeenCalled();
  if (process.env.CREATE_PARTNER_OUT) {
    writeFileSync(process.env.CREATE_PARTNER_OUT, JSON.stringify(evidence, null, 1));
  }
});

let newPartnerId = "";

describe("create partner", () => {
  test("only an admin can create a partner", async () => {
    const before = await partnerCount();
    const outcome = async () => {
      try {
        const r = await createPartnerAction(valid());
        return r.ok ? "created" : "refused";
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        if (m.includes("NEXT_REDIRECT")) return "sent to sign in";
        if (m.includes("NEXT_HTTP_ERROR_FALLBACK;404") || m.includes("NEXT_NOT_FOUND")) return "not found";
        return m;
      }
    };
    h.session = null;
    check("signed out caller", "sent to sign in", await outcome());
    h.session = { user: { id: customerId, role: "customer" } };
    check("customer caller", "not found", await outcome());
    h.session = { user: { id: customerId, role: "partner" } };
    check("partner caller", "not found", await outcome());
    check("partners made by refused callers", before, await partnerCount());
  });

  test("invalid fields are refused and nothing is written", async () => {
    asAdmin();
    const [pBefore, uBefore] = [await partnerCount(), await userCount()];
    const bad = async (over: Record<string, string>, drop?: string) => {
      const fd = valid(over);
      if (drop) fd.delete(drop);
      return (await createPartnerAction(fd)).ok;
    };
    check("empty name", false, await bad({ businessName: "   " }));
    check("one letter name", false, await bad({ businessName: "A" }));
    check("name over 120 characters", false, await bad({ businessName: "x".repeat(121) }));
    check("missing name", false, await bad({}, "businessName"));
    check("email without @", false, await bad({ email: "not-an-email" }));
    check("email with a space inside", false, await bad({ email: "a b@example.test" }));
    // An email is optional now (name-only partners, tests/unit/partner-no-email.test.ts);
    // an email that is typed must still be valid and confirmed.
    check("email not confirmed by the admin", false, await bad({}, "emailVerified"));
    check("partners after refused forms", pBefore, await partnerCount());
    check("users after refused forms", uBefore, await userCount());
  });

  test("a valid create makes one approved partner with no commission", async () => {
    asAdmin();
    const r = await createPartnerAction(valid({ businessName: "  Fictional   Wholesale Coach ", email: "  Fict.Coach@Example.TEST " }));
    if (!r.ok) throw new Error(r.error);
    newPartnerId = r.partnerId;
    check("confirmation names the partner", "Fictional Wholesale Coach", r.businessName);
    const p = (await db.query.partners.findFirst({ where: eq(s.partners.id, r.partnerId), with: { user: true } }))!;
    check("status", "approved", p.status);
    check("approved date set", true, p.approvedAt instanceof Date);
    check("referral commission", "none", p.commissionRateBps == null ? "none" : String(p.commissionRateBps));
    check("referral code", "none", p.referralCode ?? "none");
    check("email stored trimmed and lowercased", "fict.coach@example.test", p.user!.email);
    check("user role", "partner", p.user!.role);
    check("no password set", true, p.user!.passwordHash == null);
    check("email not marked verified for sign in", true, p.user!.emailVerified == null);
    const [log] = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, r.partnerId));
    check("audit entry", "partner.created_by_admin", log.action);
    check("listed on the Partners page", true, (await partnerVolumes()).some((x) => x.partnerId === r.partnerId));
  });

  test("duplicates are refused and point to the existing record", async () => {
    asAdmin();
    const before = await partnerCount();
    for (const email of ["fict.coach@example.test", "FICT.COACH@EXAMPLE.TEST", "  fict.coach@example.test  ", "Fict.Coach@example.test"]) {
      const r = await createPartnerAction(valid({ businessName: "Another Name", email }));
      check(`same email as "${email}" refused`, false, r.ok);
      check(`same email as "${email}" links the existing partner`, `/admin/partners/${newPartnerId}`, !r.ok && r.existing ? r.existing.href : "none");
    }
    for (const businessName of ["Fictional Wholesale Coach", "fictional wholesale coach", "  FICTIONAL  wholesale COACH ", "existing coach co"]) {
      const r = await createPartnerAction(valid({ businessName, email: "someone.new@example.test" }));
      check(`same name as "${businessName}" refused`, false, r.ok);
      check(`same name as "${businessName}" links a partner`, "partner", !r.ok && r.existing ? r.existing.kind : "none");
    }
    const shopper = await createPartnerAction(valid({ businessName: "Shopper Wholesale", email: "Shopper@Example.test" }));
    check("email of an existing customer account refused, not merged", false, shopper.ok);
    check("links the existing account", `/admin/customers/${customerId}`, !shopper.ok && shopper.existing ? shopper.existing.href : "none");
    const staff = await createPartnerAction(valid({ businessName: "Staff Wholesale", email: "cp-admin@example.test" }));
    check("email of a staff account refused", false, staff.ok);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, customerId));
    check("existing customer role unchanged", "customer", u.role);
    check("partners after duplicate attempts", before, await partnerCount());
  });

  test("the new partner is in the Create payment link picker at once", async () => {
    const fd = await wholesaleFormData();
    check("in the picker", true, fd.partners.some((p) => p.id === newPartnerId));
    check("existing partner still in the picker", true, fd.partners.some((p) => p.id === existingPartnerId));
  });

  test("a wholesale pricing rule can be set on it", async () => {
    asAdmin();
    const r = await addPricingRule(form({ partnerId: newPartnerId, productId, minQty: "5", unitPriceCents: "29000" }));
    check("pricing rule saved", true, r.ok);
    const fd = await wholesaleFormData();
    const rule = fd.rules.find((x) => x.partnerId === newPartnerId);
    check("rule shown to the payment link form", 29000, rule?.unitPriceCents ?? 0);
  });

  test("a payment link for it locks quantity times unit price and earns no commission", async () => {
    asAdmin();
    // A commission rate set on purpose: a payment link must still earn none.
    check("commission rate set", true, (await updatePartnerSettings(newPartnerId, { commissionRateBps: 1500, status: "approved" })).ok);
    checkoutAmounts = [];
    const r = await createWholesaleOrder(
      db,
      { partnerId: newPartnerId, productId, quantity: 7, unitPriceCents: 29000, expectedTotalCents: 203000, currency: "USD", buyerEmail: null, expiresInDays: 7, actorUserId: adminId, requestKey: "cp-req-1-fixture" },
      deps,
    );
    if (!r.ok) throw new Error(r.error);
    const [link] = await db.select().from(s.bulkPaymentLinks).where(eq(s.bulkPaymentLinks.bulkSaleId, r.bulkSaleId));
    check("link belongs to the new partner", newPartnerId, link.partnerId);
    check("locked total is 7 x $290.00", 203000, link.totalCents);
    check("amount asked of the processor", 203000, checkoutAmounts[0]);
    const [sale] = await db.select().from(s.bulkSales).where(eq(s.bulkSales.id, r.bulkSaleId));
    check("bulk order named after the partner", "Fictional Wholesale Coach", sale.coachName);
    check("bulk order unpaid until paid", "unpaid", String(sale.paymentStatus));
    const wrong = await createWholesaleOrder(
      db,
      { partnerId: newPartnerId, productId, quantity: 7, unitPriceCents: 29000, expectedTotalCents: 200000, currency: "USD", buyerEmail: null, expiresInDays: 7, actorUserId: adminId, requestKey: "cp-req-2-fixture" },
      deps,
    );
    check("a total that is not quantity times unit price is refused", false, wrong.ok);
    check("partner commissions", 0, Number((await db.select({ n: count() }).from(s.commissions))[0].n));
    check("affiliate commissions", 0, Number((await db.select({ n: count() }).from(s.affiliateCommissions))[0].n));
  });

  test("the application approval flow is unchanged", async () => {
    asAdmin();
    const [app] = await db
      .insert(s.partnerApplications)
      .values({ name: "Applicant Person", email: "Applicant@Example.test", tiktokHandle: "@fictional_applicant" })
      .returning();
    check("approve an application", true, (await approveApplication(app.id, null)).ok);
    const u = (await db.query.users.findFirst({ where: eq(s.users.email, "applicant@example.test") }))!;
    const p = (await db.query.partners.findFirst({ where: eq(s.partners.userId, u.id) }))!;
    check("approved partner from application", "approved", p.status);
    check("application partner gets a referral code as before", true, Boolean(p.referralCode));
    check("approval email still sent as before", 1, sendEmail.mock.calls.length);
    sendEmail.mockClear();
  });
});
