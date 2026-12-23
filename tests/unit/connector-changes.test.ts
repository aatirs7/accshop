import { beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => {
  process.env.CONNECTOR_OWNER_EMAILS = "owner@example.test";
  process.env.APP_URL = "https://shop.example.test";
  return { db: null as unknown as Database, mail: vi.fn(), push: vi.fn(), fetch: vi.fn() };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: h.mail }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: h.push }));
vi.mock("next/cache", () => ({
  revalidatePath: () => {
    throw new Error("a page was refreshed inside a change");
  },
}));

import type { Group } from "@/lib/connector/rules";
import { GROUP_KEYS } from "@/lib/connector/rules";
import { setGroup } from "@/lib/connector/store";
import { GROUP_TOOLS } from "@/lib/connector/tools";
import { supplierFinance } from "@/lib/finance/reports";
import { supplierBalances } from "@/lib/purchasing/store";
import { shopToday } from "@/lib/orders/status";
import { PRIVATE, makeShop, type Shop } from "../fixtures/connector-shop";

let w: Shop;
const today = shopToday();
beforeEach(async () => {
  h.mail.mockClear();
  h.push.mockClear();
  h.fetch.mockReset().mockRejectedValue(new Error("nothing may call out"));
  vi.stubGlobal("fetch", h.fetch);
  w = await makeShop((db) => (h.db = db));
}, 120_000);

const po = async (over: Partial<typeof s.purchaseOrders.$inferInsert> = {}) =>
  (await w.db.insert(s.purchaseOrders).values({ reference: `PO-${Math.random().toString(36).slice(2, 7)}`, supplierId: w.supplier.id, units: 4, unitPriceCents: 21000, paymentTerms: "prepay", status: "ordered", notes: PRIVATE.poNotes, ...over }).returning())[0].id;
/** A unit that arrived on an order, in the review state given. */
const arrived = async (poId: string, reviewStatus: "approved" | "rejected" | "pending") => {
  const [r] = await w.db.insert(s.purchaseReceipts).values({ purchaseOrderId: poId, receivedOn: today }).returning();
  return w.stock({ purchaseReceiptId: r.id, reviewStatus });
};
/** A bulk sale of two with both accounts assigned at $210. */
const costed = async () => {
  const b = await w.bulk({}, 2);
  for (const id of b.slots) await w.db.update(s.accountSlots).set({ stockAccountId: await w.stock({ used: true }), supplierId: w.supplier.id, unitCostCents: 21000 }).where(eq(s.accountSlots.id, id));
  return b;
};

type Case = {
  name: string;
  group: Group;
  tool: string;
  /** Tables the save may touch, besides the preview and the audit log. */
  tables: string[];
  make: () => Promise<{ args: Record<string, unknown>; spoil: () => Promise<unknown>; shows: string[]; check?: (r: Any) => Promise<void> | void }>;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const CASES: Case[] = [
  {
    name: "a draft order is marked ordered",
    group: "steps",
    tool: "prepare_order_placed",
    tables: ["purchase_orders", "purchase_order_events"],
    make: async () => {
      const id = await po({ status: "draft" });
      return { args: { purchase_order_id: id }, spoil: () => w.db.update(s.purchaseOrders).set({ units: 9 }).where(eq(s.purchaseOrders.id, id)), shows: ["Nothing is sent to the supplier"], check: (r) => expect(r.after.orders[0]).toMatchObject({ status: "Ordered", units_due: 4 }) };
    },
  },
  {
    name: "an order is cancelled and keeps the advance on record",
    group: "steps",
    tool: "prepare_order_cancelled",
    tables: ["purchase_orders", "purchase_order_events"],
    make: async () => {
      const id = await po();
      await arrived(id, "approved");
      await w.db.insert(s.supplierPayments).values({ supplierId: w.supplier.id, purchaseOrderId: id, kind: "advance", amountCents: 42000, paidOn: today });
      return {
        args: { purchase_order_id: id, reason: "Supplier closed" },
        spoil: () => w.db.insert(s.supplierPayments).values({ supplierId: w.supplier.id, purchaseOrderId: id, kind: "advance", amountCents: 100, paidOn: today }),
        shows: ["cannot be opened again", "3 units still due", "$210 already paid stays recorded"],
        check: (r) => expect(r.after.supplier).toMatchObject({ units_due: 0, unused_advance: "$210", paid: "$420", payable: "$0" }),
      };
    },
  },
  {
    name: "a rejected unit gets its outcome",
    group: "steps",
    tool: "prepare_unit_outcome",
    tables: ["purchase_orders", "purchase_order_events", "purchase_unit_outcomes"],
    make: async () => {
      const id = await po({ units: 1 });
      const unit = await arrived(id, "rejected");
      const list = await w.caller(await w.grant(["steps"]))("list_rejected_units");
      expect(list.units).toEqual([expect.objectContaining({ stock_account_id: unit, purchase_order_id: id })]);
      return { args: { purchase_order_id: id, stock_account_id: unit, outcome: "write_off" }, spoil: () => w.db.update(s.stockAccounts).set({ reviewStatus: "pending" }).where(eq(s.stockAccounts.id, unit)), shows: ["cannot be changed once it is saved"], check: (r) => expect([r.before.supplier.units_due, r.after.supplier.units_due]).toEqual([1, 0]) };
    },
  },
  {
    name: "a sale's source is recorded",
    group: "desk",
    tool: "prepare_sale_source",
    tables: ["sale_sources"],
    make: async () => {
      const m = await w.manual();
      return {
        args: { sale_id: `manual:${m.id}`, source: "post", platform: "instagram", known_by: "buyer_said" },
        spoil: () => w.db.update(s.saleSources).set({ lastChannel: "other", knownBy: "owner_chose" }).where(eq(s.saleSources.manualOrderId, m.id)),
        shows: ["Before: Unknown", "changes no price, commission or total"],
        check: (r) => expect(r.after.source).toMatchObject({ platform: "Instagram" }),
      };
    },
  },
  {
    name: "a note goes under the one already there, which is never shown",
    group: "desk",
    tool: "prepare_note",
    tables: ["orders"],
    make: async () => {
      const o = await w.siteOrder();
      return {
        args: { sale_id: `site:${o.id}`, note: "Wants two more in January" },
        spoil: () => w.db.update(s.orders).set({ adminNotes: "other" }).where(eq(s.orders.id, o.id)),
        shows: ["Wants two more in January", "Only you see it"],
        check: async () => {
          const [row] = await w.db.select().from(s.orders).where(eq(s.orders.id, o.id));
          expect(row.adminNotes).toBe(`${PRIVATE.adminNotes}\n${today}: Wants two more in January`);
        },
      };
    },
  },
  {
    name: "a low stock alert is set",
    group: "desk",
    tool: "prepare_stock_alert",
    tables: ["stock_thresholds"],
    make: async () => {
      await w.stock();
      return { args: { product_id: w.product.id, alert_below: 3 }, spoil: () => w.stock(), shows: ["warn below 3 ready accounts", "will show as low"], check: (r) => expect(r.after).toMatchObject({ ready: 1, alert_below: 3, low: true }) };
    },
  },
  {
    name: "a manual sale is recorded",
    group: "sales",
    tool: "prepare_manual_sale",
    tables: ["manual_orders", "sale_sources"],
    make: async () => ({
      args: { customer_name: "Alex Stone", amount: "500", accounts: 1, sold_on: today, supplier_id: w.supplier.id },
      spoil: () => w.manual({ customerName: "Someone Else" }),
      shows: ["Alex Stone, 1 account, $500", "takes no payment, sends nothing"],
      check: async (r) => {
        expect([r.before.all_sales, r.after.all_sales]).toEqual([{ revenue: "$0", contribution: "$0" }, { revenue: "$500", contribution: "$290" }]);
        const [m] = await w.db.select().from(s.manualOrders);
        expect(m).toMatchObject({ amountCents: 50000, profitEntered: false, createdBy: w.owner });
      },
    }),
  },
  {
    name: "a bulk order is recorded, with no commission",
    group: "sales",
    tool: "prepare_bulk_sale",
    tables: ["bulk_sales", "sale_sources"],
    make: async () => ({ args: { buyer_name: "Harbor Course", amount: 700, accounts: 2, sold_on: today, profit: "-20" }, spoil: () => w.bulk(), shows: ["2 accounts, $700"], check: (r) => expect(r.after.all_sales.revenue).toBe("$700") }),
  },
  {
    name: "a manual sale is corrected, and corrected back",
    group: "sales",
    tool: "prepare_sale_correction",
    tables: ["manual_orders"],
    make: async () => {
      const m = await w.manual();
      return {
        args: { sale_id: `manual:${m.id}`, amount: "450", reason: "Typed wrong" },
        spoil: () => w.db.update(s.manualOrders).set({ accounts: 3 }).where(eq(s.manualOrders.id, m.id)),
        shows: ["Amount: $500, then $450", "correct it back"],
        check: async (r) => {
          expect([r.before.all_sales.revenue, r.after.all_sales.revenue]).toEqual(["$500", "$450"]);
          const go = w.caller(await w.grant(["sales"]));
          const back = await go("prepare_sale_correction", { sale_id: `manual:${m.id}`, amount: "500", reason: "It was right" });
          expect((await go("confirm_entry", { preview_id: back.preview_id })).after).toEqual(r.before);
          const [row] = await w.db.select().from(s.manualOrders);
          expect(row.notes).toBe(PRIVATE.manualNotes);
        },
      };
    },
  },
  {
    name: "account costs are corrected, and only this sale's profit moves",
    group: "sales",
    tool: "prepare_account_cost",
    tables: ["account_slots"],
    make: async () => {
      const b = await costed();
      const owed = [...(await supplierBalances(w.db)).entries()];
      const [fin] = await supplierFinance(w.db);
      return {
        args: { sale_id: `bulk:${b.id}`, account_ids: b.slots.map((x) => `s:${x}`), cost_each: "180", reason: "The supplier charged less" },
        spoil: () => w.db.update(s.accountSlots).set({ unitCostCents: 20000 }).where(eq(s.accountSlots.id, b.slots[0])),
        shows: ["cost of 2 accounts", "Before: $210, $210", "what you owe suppliers stay as they are"],
        check: async (r) => {
          expect([r.before.all_sales, r.after.all_sales]).toEqual([{ revenue: "$700", contribution: "$280" }, { revenue: "$700", contribution: "$340" }]);
          expect([...(await supplierBalances(w.db)).entries()]).toEqual(owed);
          expect((await supplierFinance(w.db))[0]).toEqual({ ...fin, assignedCostCents: 36000, replacementAdjustedCostCents: 18000 });
        },
      };
    },
  },
  {
    name: "a finished delivery is recorded and starts the warranty",
    group: "completed",
    tool: "prepare_delivered",
    tables: ["deliverables"],
    make: async () => {
      const o = await w.siteOrder({ quantity: 2, paidAt: w.ago(3), createdAt: w.ago(3) });
      return {
        args: { sale_id: `site:${o.id}`, account_ids: [`d:${o.accounts[0]}`], delivered_on: shopToday(w.ago(1)) },
        spoil: () => w.db.insert(s.credentials).values({ deliverableId: o.accounts[0], ciphertext: Buffer.from("x"), iv: Buffer.from("x"), authTag: Buffer.from("x"), fingerprint: "x", createdBy: w.owner } as never),
        shows: ["No login, email or message is sent", "cannot be undone from here"],
        check: (r) => expect(r.after.sale.each_account.filter((a: Any) => a.delivered_on === shopToday(w.ago(1)))).toHaveLength(1),
      };
    },
  },
  {
    name: "a delivery on a bulk order sets up its accounts first",
    group: "completed",
    tool: "prepare_delivered",
    tables: ["account_slots"],
    make: async () => {
      const b = await w.bulk();
      return { args: { sale_id: `bulk:${b.id}`, delivered_on: today }, spoil: () => w.db.update(s.bulkSales).set({ accounts: 3 }).where(eq(s.bulkSales.id, b.id)), shows: ["2 accounts", "sets up the 2 accounts"], check: (r) => expect(r.after.sale.each_account.map((a: Any) => a.state)).toEqual(["delivered", "delivered"]) };
    },
  },
  {
    name: "an outside payment is recorded and nobody is told",
    group: "completed",
    tool: "prepare_order_payment",
    tables: ["orders", "payments", "deliverables"],
    make: async () => {
      const [o] = await w.db.insert(s.orders).values({ orderCode: "ACC-PEND", userId: w.buyer, productId: w.product.id, quantity: 2, unitPriceCents: 55000, totalCents: 110000, paymentMethod: "zelle", paymentStatus: "pending" }).returning();
      await w.db.insert(s.saleSources).values({ orderId: o.id });
      return {
        args: { sale_id: `site:${o.id}`, amount_received: "1100", reference: "ZT-1" },
        spoil: () => w.db.update(s.orders).set({ quantity: 3 }).where(eq(s.orders.id, o.id)),
        shows: ["moves no money and tells nobody", "Commission under the shop's own rules: $0", "2 accounts will wait"],
        check: async (r) => {
          expect(r.after.all_sales.revenue).toBe("$1,100");
          expect(await w.db.select().from(s.deliverables).where(eq(s.deliverables.orderId, o.id))).toHaveLength(2);
        },
      };
    },
  },
  {
    name: "a claim goes in review without telling the buyer",
    group: "care",
    tool: "prepare_claim_review",
    tables: ["warranty_claims"],
    make: async () => {
      const o = await w.siteOrder();
      const [c] = await w.db.insert(s.warrantyClaims).values({ deliverableId: o.accounts[0], orderId: o.id, userId: w.buyer, reason: PRIVATE.claimReason, resolutionNotes: PRIVATE.claimNotes }).returning();
      return { args: { claim_id: c.id, note: "Asked the supplier" }, spoil: () => w.db.update(s.warrantyClaims).set({ status: "denied" }).where(eq(s.warrantyClaims.id, c.id)), shows: ["The buyer is not told"], check: (r) => expect(r.after.claim).toEqual({ order_code: o.code, state: "in review", note_added: true }) };
    },
  },
  {
    name: "a stock account is rejected and its order is brought in line",
    group: "care",
    tool: "prepare_stock_rejection",
    tables: ["stock_accounts", "purchase_orders", "purchase_order_events"],
    make: async () => {
      const id = await po({ units: 1, status: "completed" });
      const unit = await arrived(id, "approved");
      return {
        args: { stock_account_id: unit, reason: "Sign in failed" },
        spoil: () => w.db.update(s.stockAccounts).set({ unitCostCents: 1 }).where(eq(s.stockAccounts.id, unit)),
        shows: ["cannot be approved again", "Ready stock: 1, then 0"],
        check: (r) => expect([r.before.supplier, r.after.supplier].map((x) => [x.payable, x.units_due])).toEqual([["$210", 0], ["$0", 1]]),
      };
    },
  },
];

const quiet = () => {
  expect(h.mail).not.toHaveBeenCalled();
  expect(h.push).not.toHaveBeenCalled();
  expect(h.fetch).not.toHaveBeenCalled();
};
const clean = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/sentinel|@/i);

describe("every change, the same way", () => {
  test("each prepare tool of each group has a case here", () => {
    const tools = GROUP_KEYS.flatMap((k) => Object.entries(GROUP_TOOLS[k]).flatMap(([name, t]) => (t.prepare ? [`${k} ${name}`] : [])));
    expect([...new Set(CASES.map((c) => `${c.group} ${c.tool}`))].sort()).toEqual(tools.sort());
  });

  test.each(CASES)("$name", async ({ group, tool, tables, make }) => {
    const { args, shows, check } = await make();
    // Off: refused, for a reader, for purchasing, and with every other group on.
    for (const g of [await w.grant([]), await w.grant([], true), await w.grant(GROUP_KEYS.filter((k) => k !== group), true)]) await expect(w.caller(g)(tool, args)).rejects.toThrow("not switched this on");

    const go = w.caller(await w.grant([group]));
    const start = await w.dump(["connector_previews"]);
    const p = await go(tool, args);
    expect(p.saved).toBe(false);
    for (const line of shows) expect(p.preview.join("\n")).toContain(line);
    clean(p);
    expect(p.preview.join(" ")).not.toMatch(/undefined|NaN|\[object|null|[\u2013\u2014]/);
    expect(await w.dump(["connector_previews"]), "a preview changes nothing").toEqual(start);

    // Two yeses at once, then a third: one save, one answer.
    const [r1, r2] = await Promise.all([go("confirm_entry", { preview_id: p.preview_id }), go("confirm_entry", { preview_id: p.preview_id })]);
    const saved = await w.dump(["connector_previews"]);
    const r3 = await go("confirm_entry", { preview_id: p.preview_id });
    expect([r1, r2].filter((r) => r.note)).toHaveLength(1);
    expect(r3.entries).toEqual(r1.entries);
    expect(await w.dump(["connector_previews"])).toEqual(saved);
    expect(r1).toMatchObject({ saved: true, before: p.before, after: p.after });
    clean([r1, r2, r3]);
    const changed = Object.keys(saved).filter((t) => saved[t] !== start[t]);
    expect(changed.sort(), "only what this is about").toEqual([...tables, "audit_logs"].sort());
    const log = await w.db.select().from(s.auditLogs).where(sql`${s.auditLogs.metadata}->>'via' = 'connector' and ${s.auditLogs.metadata}->>'previewKey' is not null`);
    expect(log.length).toBeGreaterThan(0);
    for (const l of log) expect(l).toMatchObject({ actorUserId: w.owner, metadata: { app: "ChatGPT", what: expect.any(String) } });
    clean(log);
    await check?.(r1);
    quiet();
  });

  test.each(CASES)("$name: refused when the records moved, the group went off, or it is late", async ({ group, tool, make }) => {
    const { args, spoil } = await make();
    const g = await w.grant([group]);
    const go = w.caller(g);
    const other = w.caller(await w.grant([group]));
    const late = await go(tool, args);
    await expect(go("confirm_entry", { preview_id: late.preview_id }, new Date(Date.now() + 11 * 60_000))).rejects.toThrow("older than 10 minutes");
    await expect(other("confirm_entry", { preview_id: late.preview_id })).rejects.toThrow("not found");
    const stale = await go(tool, args);
    await spoil();
    const before = await w.dump(["connector_previews"]);
    await expect(go("confirm_entry", { preview_id: stale.preview_id })).rejects.toThrow();
    // Off and on again: a preview from before never comes back.
    await setGroup(w.db, w.owner, g.id, group, false);
    await expect(go("confirm_entry", { preview_id: late.preview_id })).rejects.toThrow(/not found|only read/);
    await setGroup(w.db, w.owner, g.id, group, true);
    await expect(go("confirm_entry", { preview_id: stale.preview_id })).rejects.toThrow("not found");
    expect(await w.dump(["connector_previews", "audit_logs", "connector_grants"])).toEqual(Object.fromEntries(Object.entries(before).filter(([k]) => !["audit_logs", "connector_grants"].includes(k))));
    quiet();
  });
});

describe("what each group refuses", () => {
  const go = async (g: Group, name: string, args: unknown) => w.caller(await w.grant([g]))(name, args);

  test("sales: duplicates, locked orders, and contact details", async () => {
    const sale = { customer_name: "Alex Stone", amount: "550", accounts: 1, sold_on: today };
    const site = await w.siteOrder();
    await expect(go("sales", "prepare_manual_sale", sale)).rejects.toMatchObject({ message: expect.stringContaining("already recorded on that day"), data: { matches: [expect.objectContaining({ sale_id: `site:${site.id}` })] } });
    expect((await go("sales", "prepare_manual_sale", { ...sale, confirmedNotDuplicate: true })).preview.join(" ")).toContain("saved as a separate sale");
    for (const bad of [{ customer_name: "a@example.test" }, { customer_name: "+1 555 010 7788" }, { sold_on: "2099-01-01" }, { sold_on: "2026-02-31" }, { amount: "0" }, { note: "password: abc" }, { note: "write to a@example.test" }, { note: "call +1 (555) 010-7788" }, { supplier_id: "nobody" }]) await expect(go("sales", "prepare_manual_sale", { ...sale, amount: "1", ...bad }), JSON.stringify(bad)).rejects.toThrow();
    const link = await w.link("paid");
    await expect(go("sales", "prepare_sale_correction", { sale_id: `bulk:${link.id}`, amount: "1", reason: "no reason" })).rejects.toThrow("locked");
    await expect(go("sales", "prepare_sale_correction", { sale_id: `site:${site.id}`, amount: "1", reason: "no reason" })).rejects.toThrow("locked");
    const m = await w.manual();
    await expect(go("sales", "prepare_sale_correction", { sale_id: `manual:${m.id}`, amount: "500", reason: "same" })).rejects.toThrow("already what is recorded");
    await expect(go("sales", "prepare_sale_correction", { sale_id: `manual:${m.id}`, reason: "nothing" })).rejects.toThrow("what should change");
    await expect(go("sales", "prepare_account_cost", { sale_id: `bulk:${link.id}`, account_ids: [`s:${link.slots[0]}`], cost_each: "180", reason: "not assigned" })).rejects.toThrow("no stock account assigned");
  });

  test("a replacement's cost moves in the replacement charge too, and nowhere else", async () => {
    const o = await w.siteOrder();
    const stock = await w.stock({ used: true });
    const [d] = await w.db.insert(s.deliverables).values({ orderId: o.id, status: "delivered", deliveredAt: w.now, replacesDeliverableId: o.accounts[0], costCents: 21000 }).returning();
    const [slot] = await w.db.insert(s.accountSlots).values({ kind: "retail", deliverableId: d.id, stockAccountId: stock, supplierId: w.supplier.id, unitCostCents: 21000 }).returning();
    await w.db.insert(s.replacements).values({ accounts: 1, costCents: 21000, replacedAt: w.now, slotId: slot.id, stockAccountId: stock });
    const before = await w.dump(["connector_previews", "audit_logs"]);
    const g = w.caller(await w.grant(["sales"]));
    const p = await g("prepare_account_cost", { sale_id: `site:${o.id}`, account_ids: [`d:${d.id}`], cost_each: "180", reason: "Price was lower" });
    await g("confirm_entry", { preview_id: p.preview_id });
    const after = await w.dump(["connector_previews", "audit_logs"]);
    expect(Object.keys(after).filter((t) => after[t] !== before[t] && t !== "connector_grants").sort()).toEqual(["account_slots", "deliverables", "replacements"]);
    const cost = (x: Any) => Number(x.all_sales.contribution.replace(/[$,]/g, ""));
    expect(cost(p.after) - cost(p.before)).toBe(30);
  });

  test("deliveries: nothing that would show a login, move a warranty or skip a payment", async () => {
    const day = { delivered_on: today };
    const o = await w.siteOrder();
    const secret = Buffer.from("x");
    await w.db.insert(s.credentials).values({ deliverableId: o.accounts[0], ciphertext: secret, iv: secret, authTag: secret, fingerprint: "x", createdBy: w.owner } as never);
    await expect(go("completed", "prepare_delivered", { sale_id: `site:${o.id}`, ...day })).rejects.toThrow("would show it to them");
    const unpaid = await w.link("unpaid");
    await expect(go("completed", "prepare_delivered", { sale_id: `bulk:${unpaid.id}`, ...day })).rejects.toThrow("not paid");
    const paid = await w.link("paid");
    expect((await go("completed", "prepare_delivered", { sale_id: `bulk:${paid.id}`, ...day })).saved).toBe(false);
    await w.db.update(s.partners).set({ portalEnabledAt: w.now });
    await expect(go("completed", "prepare_delivered", { sale_id: `bulk:${paid.id}`, ...day })).rejects.toThrow("has a portal");
    const m = await w.manual({}, 1);
    await w.db.update(s.accountSlots).set({ deliveredAt: w.ago(1) }).where(eq(s.accountSlots.id, m.slots[0]));
    await expect(go("completed", "prepare_delivered", { sale_id: `manual:${m.id}`, account_ids: [`s:${m.slots[0]}`], ...day })).rejects.toThrow("already has a delivery");
    await expect(go("completed", "prepare_delivered", { sale_id: `manual:${m.id}`, ...day })).rejects.toThrow("already delivered");
    const fresh = await w.manual({}, 1);
    for (const delivered_on of ["2099-01-01", shopToday(w.ago(5)), "2026-02-31"]) await expect(go("completed", "prepare_delivered", { sale_id: `manual:${fresh.id}`, delivered_on }), delivered_on).rejects.toThrow();
    await expect(go("completed", "prepare_delivered", { sale_id: `manual:${fresh.id}`, account_ids: [`s:${m.slots[0]}`], ...day })).rejects.toThrow("not on this sale");
    const old = await w.manual({ createdAt: w.ago(60), soldAt: w.ago(60) });
    await expect(go("completed", "prepare_delivered", { sale_id: `manual:${old.id}`, ...day })).rejects.toThrow("before accounts were tracked");
  });

  test("payments: the full amount of an unpaid hand paid order, with the shop's own commission", async () => {
    const order = async (over: Partial<typeof s.orders.$inferInsert>) => (await w.db.insert(s.orders).values({ orderCode: `ACC-${Math.random()}`, userId: w.buyer, productId: w.product.id, quantity: 1, unitPriceCents: 55000, totalCents: 55000, paymentMethod: "zelle", paymentStatus: "pending", ...over }).returning())[0].id;
    const pay = (id: string, amount = "550") => go("completed", "prepare_order_payment", { sale_id: `site:${id}`, amount_received: amount });
    await expect(pay(await order({}), "500")).rejects.toThrow("Only the full amount");
    for (const paymentMethod of ["stripe", "blitz"] as const) await expect(pay(await order({ paymentMethod }))).rejects.toThrow("by card");
    for (const paymentStatus of ["paid", "refunded", "cancelled"] as const) await expect(pay(await order({ paymentStatus }))).rejects.toThrow();
    const link = await w.link("unpaid");
    await expect(go("completed", "prepare_order_payment", { sale_id: `bulk:${link.id}`, amount_received: "900" })).rejects.toThrow("confirms its own payment");
    expect(await w.db.select().from(s.payments)).toHaveLength(0);
    expect(await w.db.select().from(s.commissions)).toHaveLength(0);
    quiet();
  });

  test("stock and claims: nothing that is in use or already decided", async () => {
    await expect(go("care", "prepare_stock_rejection", { stock_account_id: await w.stock({ used: true }), reason: "Failed" })).rejects.toThrow("assigned to an order");
    await expect(go("care", "prepare_stock_rejection", { stock_account_id: await w.stock({ reviewStatus: "rejected" }), reason: "Failed" })).rejects.toThrow("already rejected");
    const o = await w.siteOrder();
    const [c] = await w.db.insert(s.warrantyClaims).values({ deliverableId: o.accounts[0], orderId: o.id, userId: w.buyer, reason: "x", status: "denied" }).returning();
    await expect(go("care", "prepare_claim_review", { claim_id: c.id })).rejects.toThrow("already decided");
  });

  test("notes: both kinds of target, never both, and never past the limit", async () => {
    const m = await w.manual();
    await expect(go("desk", "prepare_note", { note: "Hello there" })).rejects.toThrow("either");
    await expect(go("desk", "prepare_note", { note: "Hello there", sale_id: `manual:${m.id}`, partner_id: w.partner.id })).rejects.toThrow("either");
    await w.db.update(s.manualOrders).set({ notes: "x".repeat(1995) });
    await expect(go("desk", "prepare_note", { note: "Hello there", sale_id: `manual:${m.id}` })).rejects.toThrow("already full");
    const g = w.caller(await w.grant(["desk"]));
    const p = await g("prepare_note", { note: "Prefers Fridays", partner_id: w.partner.id });
    await g("confirm_entry", { preview_id: p.preview_id });
    expect((await w.db.select().from(s.partners))[0].notes).toBe(`${PRIVATE.partnerNotes}\n${today}: Prefers Fridays`);
  });

  test("a sale with no recorded source stays that way", async () => {
    const m = await w.manual();
    await w.db.delete(s.saleSources).where(and(eq(s.saleSources.manualOrderId, m.id), isNull(s.saleSources.orderId)));
    await expect(go("desk", "prepare_sale_source", { sale_id: `manual:${m.id}`, source: "post" })).rejects.toThrow("before sources were recorded");
  });
});
