import { beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => {
  process.env.CONNECTOR_OWNER_EMAILS = "owner@example.test";
  process.env.APP_URL = "https://shop.example.test";
  return { db: null as unknown as Database, session: null as null | { user: { id: string; role: string; email: string } } };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));

import { setConnectorGroup } from "@/actions/admin/connector";
import ConnectorPage from "@/app/admin/connector/page";
import { overviewMoney } from "@/lib/admin/dashboard";
import { shopDays } from "@/lib/admin/metrics-range";
import { RECORD_TOOLS } from "@/lib/connector/records";
import { GROUPS, GROUP_KEYS } from "@/lib/connector/rules";
import { setGroup, setSwitch } from "@/lib/connector/store";
import { GROUP_TOOLS, INSTRUCTIONS, TOOLS, instructionsFor, toolList } from "@/lib/connector/tools";
import { formatMoney } from "@/lib/format";
import { shopToday } from "@/lib/orders/status";
import { PRIVATE, makeShop, type Shop } from "../fixtures/connector-shop";

let w: Shop;
const today = shopToday();
const made = {} as { site: Awaited<ReturnType<Shop["siteOrder"]>>; manual: string; paid: string; unpaid: string; claim: string };

beforeAll(async () => {
  w = await makeShop((db) => (h.db = db));
  h.session = { user: { id: w.owner, role: "admin", email: "owner@example.test" } };
  made.site = await w.siteOrder({ quantity: 2 });
  await w.siteOrder({}, w.nameless);
  await w.siteOrder({ paymentStatus: "refunded" });
  made.manual = (await w.manual({}, 1)).id;
  await w.manual({ customerName: PRIVATE.emailAsName });
  await w.manual({ customerName: "+1 (555) 010-7788" });
  await w.manual({ createdAt: w.ago(60), soldAt: w.ago(60), amountCents: 40000, profitCents: 12000 });
  await w.bulk({}, 2);
  made.paid = (await w.link("paid")).id;
  made.unpaid = (await w.link("unpaid")).id;
  const used = await w.stock({ used: true });
  await w.db.insert(s.accountSlots).values({ kind: "retail", deliverableId: made.site.accounts[0], stockAccountId: used, supplierId: w.supplier.id, unitCostCents: 21000 });
  await w.db.update(s.deliverables).set({ status: "delivered", deliveredAt: w.now, costCents: 21000 }).where(eq(s.deliverables.id, made.site.accounts[0]));
  for (const reviewStatus of ["approved", "approved", "pending", "legacy_unverified", "rejected"] as const) await w.stock({ reviewStatus });
  await w.db.insert(s.stockThresholds).values({ productId: w.product.id, minReady: 5 });
  await w.db.insert(s.partnerPricingRules).values({ partnerId: w.partner.id, productId: w.product.id, minQty: 1, unitPriceCents: 30000 });
  await w.db.insert(s.purchaseOrders).values({ reference: "PO-T1", supplierId: w.supplier.id, units: 4, unitPriceCents: 21000, paymentTerms: "prepay", status: "ordered", notes: PRIVATE.poNotes });
  const [c] = await w.db.insert(s.warrantyClaims).values({ deliverableId: made.site.accounts[0], orderId: made.site.id, userId: w.buyer, reason: PRIVATE.claimReason, resolutionNotes: PRIVATE.claimNotes }).returning();
  made.claim = c.id;
}, 120_000);

describe("each group is its own permission", () => {
  test("a purchasing connection sees and is told exactly what it was before", async () => {
    for (const write of [true, false]) {
      const g = await w.grant([], write);
      expect(toolList(g).map((t) => t.name).sort()).toEqual(Object.keys(TOOLS).filter((k) => write || TOOLS[k].read).sort());
      expect(instructionsFor(g)).toBe(INSTRUCTIONS);
      const go = w.caller(g);
      for (const k of GROUP_KEYS) for (const name of Object.keys(GROUP_TOOLS[k])) await expect(go(name), name).rejects.toThrow("not switched this on");
    }
  });
  test("one group brings its own tools and no other", async () => {
    for (const k of GROUP_KEYS) {
      const seen = toolList(await w.grant([k])).map((t) => t.name);
      for (const other of GROUP_KEYS) for (const name of Object.keys(GROUP_TOOLS[other])) expect(seen.includes(name), `${k} ${name}`).toBe(other === k);
      expect(seen.filter((x) => TOOLS[x]?.prepare)).toEqual([]);
    }
  });
  test("no two tools share a name, and reads are the only ones called reads", () => {
    const names = [...Object.keys(TOOLS), ...GROUP_KEYS.flatMap((k) => Object.keys(GROUP_TOOLS[k]))];
    expect(new Set(names).size).toBe(names.length);
    for (const t of toolList({ write: true, groups: GROUP_KEYS })) {
      expect(t.annotations.readOnlyHint, t.name).toBe(/^(list|get)_/.test(t.name));
      expect(t.inputSchema, t.name).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(Object.values(RECORD_TOOLS).every((t) => t.read && !t.prepare)).toBe(true);
  });
  test("every group is off to begin with; only the owner switches one, for one app, and it is written down", async () => {
    const [row] = await w.db.insert(s.connectorGrants).values({ userId: w.owner, appId: "b", appName: "ChatGPT", resource: "r", write: true, accessHash: "h1", refreshHash: "h2", accessExpiresAt: w.now, refreshExpiresAt: new Date(w.now.getTime() + 86_400_000) }).returning();
    expect(row.groups).toEqual([]);
    const other = await w.grant([]);
    expect(await setConnectorGroup(row.id, "records", true)).toEqual({ ok: true });
    expect(await setConnectorGroup(row.id, "records", true)).toEqual({ ok: true });
    const groups = async (id: string) => (await w.db.select().from(s.connectorGrants).where(eq(s.connectorGrants.id, id)))[0].groups;
    expect([await groups(row.id), await groups(other.id)]).toEqual([["records"], []]);
    for (const bad of ["everything", "__proto__", "write"]) expect(await setConnectorGroup(row.id, bad, true)).toHaveProperty("error");
    expect(await setConnectorGroup("nobody", "records", true)).toHaveProperty("error");
    const staff = await w.person("staff@example.test", "Staff", "admin");
    expect(await setGroup(w.db, staff, other.id, "records", true)).toBe(false);
    h.session = { user: { id: staff, role: "admin", email: "staff@example.test" } };
    expect(await setConnectorGroup(other.id, "records", true)).toHaveProperty("error");
    h.session = { user: { id: w.owner, role: "admin", email: "owner@example.test" } };
    const page = JSON.stringify(await ConnectorPage());
    for (const k of GROUP_KEYS) expect(page).toContain(GROUPS[k].label);
    expect(await setConnectorGroup(row.id, "records", false)).toEqual({ ok: true });
    expect(await groups(row.id)).toEqual([]);
    const log = await w.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, row.id));
    expect(log.map((l) => l.action)).toEqual(["connector.group_enabled", "connector.group_disabled"]);
  });
  test("turning the whole connection off forgets every group", async () => {
    const g = await w.grant(["records"]);
    await setSwitch(w.db, w.owner, false, w.now);
    expect(await w.db.select().from(s.connectorGrants).where(eq(s.connectorGrants.id, g.id))).toHaveLength(0);
    await setSwitch(w.db, w.owner, true, w.now);
  });
});

describe("sales and stock reports", () => {
  const go = async (name: string, args: unknown = {}) => w.caller(await w.grant(["records"]))(name, args);

  test("nothing private is in any answer, and nothing is written", async () => {
    const reader = w.caller(await w.grant(["records"]));
    const before = await w.dump();
    const out: unknown[] = [];
    for (const name of Object.keys(RECORD_TOOLS)) {
      if (name === "get_sale") for (const id of [`site:${made.site.id}`, `manual:${made.manual}`, `bulk:${made.paid}`, `bulk:${made.unpaid}`]) out.push(await reader(name, { sale_id: id }));
      else out.push(await reader(name));
    }
    // An email typed into the search must not find anyone either, or it would confirm who has an account.
    for (const search of ["sentinel", PRIVATE.namelessEmail, "example.test"]) out.push(await reader("list_sales", { search }), await reader("list_customers", { search }));
    expect(out.slice(-6).every((x) => (x as { total: number }).total === 0)).toBe(true);
    const all = JSON.stringify(out);
    for (const [k, v] of Object.entries(PRIVATE)) expect(all, k).not.toContain(v);
    expect(all).not.toMatch(/sentinel|@|ciphertext|fingerprint|"token|"notes?"|010-7788|\/pay\//i);
    expect(all).toContain("Jamie Fields");
    expect(await w.dump()).toEqual(before);
  });

  test("the report is the Overview's own figures, and days add up to the total", async () => {
    const [o] = await overviewMoney(w.db, [shopDays(today, today)]);
    const r = await go("get_sales_report", { from: today, to: today });
    expect(r.periods[0]).toMatchObject({ revenue: formatMoney(o.revenueCents), contribution: formatMoney(o.contributionCents), exact: false, accounts_sold: o.orders.accounts });
    const first = `${shopToday(w.ago(20))}`;
    const days = await go("get_sales_report", { from: first, to: today, split: "day" });
    expect(days.periods).toHaveLength(21);
    expect(days.periods.at(-1).revenue).toBe(r.periods[0].revenue);
    await expect(go("get_sales_report", { from: shopToday(w.ago(40)), to: today, split: "day" })).rejects.toThrow("31 days");
    await expect(go("get_sales_report", { from: today, to: first })).rejects.toThrow("after the last day");
    await expect(go("get_sales_report", { from: "2026-02-31", to: today })).rejects.toThrow("not a real date");
    const months = await go("get_sales_report", { from: "2026-01-01", to: "2026-03-15", split: "month" });
    expect(months.periods.map((p: { period: string }) => p.period)).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  test("sales: every kind, the right state, names without contact details, and older profit as typed", async () => {
    const all = await go("list_sales");
    expect(all.total).toBe(10);
    const by = (id: string) => all.sales.find((x: { sale_id: string }) => x.sale_id === id);
    expect(by(`site:${made.site.id}`)).toMatchObject({ order_code: made.site.code, customer: "Jamie Fields", accounts: 2, amount: "$1,100", status: "Paid", accounts_to_deliver: 1, profit: { exact: false } });
    expect(by(`bulk:${made.paid}`)).toMatchObject({ kind: "Payment link", customer: "Invented Academy", amount: "$900", status: "Paid", accounts_to_deliver: 3 });
    expect(by(`bulk:${made.unpaid}`)).toMatchObject({ status: "Unpaid", accounts_to_deliver: 0, profit: null, link_ends_on: expect.any(String) });
    expect(all.sales.filter((x: { customer: string }) => x.customer === "No name on record")).toHaveLength(3);
    expect((await go("list_sales", { type: "manual" })).sales.at(-1).profit).toEqual({ contribution: "$120", accuracy: "Older sale, as entered", exact: false });
    expect((await go("list_sales", { search: "robin" })).total).toBe(2);
    expect((await go("list_sales", { status: "to_deliver" })).total).toBe(5);
    expect((await go("list_sales", { from: today })).total).toBe(9);
    expect((await go("list_sales", { limit: 1 })).sales).toHaveLength(1);
  });

  test("one sale: each account with its cost, day and warranty", async () => {
    const x = await go("get_sale", { sale_id: `site:${made.site.id}` });
    expect(x.source).toMatchObject({ channel: "Unknown" });
    const acc = (i: number) => x.accounts.find((a: { account_id: string }) => a.account_id === `d:${made.site.accounts[i]}`);
    expect([0, 1].map((i) => [acc(i).cost, acc(i).delivered_on])).toEqual([["$210", today], [null, null]]);
    expect(acc(0).warranty_ends).toBe(shopToday(new Date(w.now.getTime() + 14 * 86_400_000)));
    expect(acc(1).warranty_ends).toContain("Starts when");
    for (const bad of ["nonsense", "site:", "drop:1", "site:nobody"]) await expect(go("get_sale", { sale_id: bad })).rejects.toThrow(/list_sales/);
  });

  test("waiting orders, stock, claims, partners and customers", async () => {
    const wait = await go("get_waiting_orders");
    expect(wait).toMatchObject({ accounts_waiting: 8, on_order_with_suppliers: 4, stock_waiting_for_a_check: 1, purchase_orders_due: [{ order: "PO-T1", units_due: 4, late: false }] });
    expect(wait.orders.find((o: { sale_id: string }) => o.sale_id === `manual:${made.manual}`).waiting_for).toContain("No product on record");
    expect((await go("get_stock")).products).toEqual([{ product_id: w.product.id, product: "Starter account", ready: 2, assigned_not_handed_over: 0, waiting_for_check: 1, older_not_checked: 1, rejected: 1, alert_below: 5, low: true }]);
    expect(await go("list_stock_to_check")).toMatchObject({ total: 1, accounts: [{ checks: { sign_in_works: false } }] });
    expect(await go("list_claims", { state: "open" })).toMatchObject({ total: 1, claims: [{ claim_id: made.claim, customer: "Jamie Fields", state: "open", already_replaced: false }] });
    expect((await go("list_claims", { state: "resolved" })).total).toBe(0);
    expect((await go("list_partners")).partners).toEqual([
      { partner_id: w.partner.id, business: "Invented Academy", state: "approved", wholesale_paid: { orders: 1, accounts: 3, amount: "$900" }, wholesale_unpaid: { orders: 1, accounts: 3, amount: "$900" }, accounts_to_deliver: 3, referred_paid: { orders: 0, accounts: 0, amount: "$0" }, prices: [{ product: "Starter account", from_quantity: 1, price_each: "$300" }] },
    ]);
    const people = await go("list_customers");
    expect(people.customers).toEqual([expect.objectContaining({ name: "Jamie Fields", orders: 1, accounts: 2, spent: "$1,100" }), expect.objectContaining({ name: "No name on record", orders: 1 })]);
  });
});
