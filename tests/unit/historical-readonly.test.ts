import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

const h = vi.hoisted(() => ({ db: null as unknown as Database, admin: true, calls: [] as string[] }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth-helpers", () => ({
  requireAdmin: async () => {
    if (!h.admin) throw new Error("NEXT_NOT_FOUND");
    return { id: "a", role: "admin" };
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { historicalDryRun } from "@/actions/admin/historical";
import { bulkBuyers, matchContext } from "@/lib/historical/context";
import { env } from "@/lib/env";
import { checkEveryTicket, ticketPreview } from "@/lib/support/ticket-preview";
import { checkTickets } from "@/actions/admin/support";

let db: Database;
let serverId: string;
const HEAD = "Date Delivered,Status,Warranty ends,Client,Delivered By";
const at = (d: string) => new Date(`${d}T17:00:00Z`);

/** Every row of every table, as one fingerprint each. */
async function everything() {
  const names = await db.execute<{ t: string }>(sql`select table_name t from information_schema.tables where table_schema = 'public' order by 1`);
  const out: Record<string, string> = {};
  for (const { t } of names.rows) out[t] = (await db.execute<{ f: string }>(sql`select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') f from ${sql.identifier(t)} x`)).rows[0].f;
  return out;
}

beforeAll(async () => {
  db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  h.db = db;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  const order = (coachName: string, accounts: number, day: string, paymentStatus: string | null = null) => db.insert(s.bulkSales).values({ coachName, accounts, revenueCents: accounts * 55000, profitCents: accounts * 34000, soldAt: at(day), paymentStatus }).returning();
  await order("Pilot Org", 2, "2026-10-01");
  const [paid] = await order("Pilot Org", 1, "2026-12-19", "paid");
  await order("Pilot Org", 9, "2026-12-19", "unpaid");
  await order("Other Org", 4, "2026-12-19");
  await db.insert(s.accountSlots).values({ kind: "bulk", bulkSaleId: paid.id, position: 1, deliveredAt: at("2026-12-20") });
  serverId = (await db.insert(s.supportServers).values({ guildId: "100", name: "Test", mode: "auto", ticketCategoryIds: ["10", "11"], staffRoleIds: ["700"], ticketPrefix: "ticket-" }).returning())[0].id;
}, 120_000);
beforeEach(() => {
  h.admin = true;
  h.calls.length = 0;
});

describe("the dry run changes nothing", () => {
  test("every table is the same before and after, for a good file and a refused one", async () => {
    const before = await everything();
    expect(Object.keys(before).length).toBeGreaterThan(30);
    const good = await historicalDryRun({ tabs: [{ tab: "Main", text: `${HEAD}\n10/02/2026,Delivered,10/16/2026,Sam,Evan\n12/20/2026,Delivered,01/03/2027,Kim,Millie` }], buyers: ["Pilot Org"] });
    expect(good.ok && good.report.suggested.map((x) => [x.order.units, x.rows.length])).toEqual([[2, 1], [1, 1]]);
    expect(good.ok && good.report.maybeInAccshopp.map((x) => x.row)).toEqual([3]);
    expect(JSON.stringify(good)).not.toMatch(/55000|34000|cents/i);
    const secret = "Blue" + "Fox!29x";
    const bad = await historicalDryRun({ tabs: [{ tab: "Main", text: `${HEAD}\n10/02/2026,Delivered,,${secret},Evan` }], buyers: ["Pilot Org"] });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain(secret);
    expect(await everything()).toEqual(before);
  });

  test("the database refuses a write in the reading transaction", async () => {
    await expect(db.transaction((tx) => tx.insert(s.partners).values({ businessName: "x" }), { accessMode: "read only" })).rejects.toThrow();
    expect((await matchContext(["Other Org"])).orders).toMatchObject([{ units: 4, soldDay: "2026-12-19" }]);
    expect(await bulkBuyers()).toEqual([{ name: "Other Org", orders: 1, units: 4 }, { name: "Pilot Org", orders: 2, units: 3 }]);
  });

  test("the server checks for itself, and only for the owner", async () => {
    for (const raw of [null, {}, { tabs: [], buyers: [] }, { tabs: [{ tab: "A", text: HEAD }, { tab: "A", text: HEAD }], buyers: [] }, { tabs: [{ tab: "A", text: `${HEAD},Password` }], buyers: [] }]) expect((await historicalDryRun(raw)).ok).toBe(false);
    const y = { tab: "A", added: 2026, fromRow: 4, fromYear: null, warranty: null };
    for (const years of [[y], [{ ...y, fromRow: null, added: 1999 }], [{ ...y, fromRow: null, warranty: "guess" }]]) expect((await historicalDryRun({ tabs: [{ tab: "A", text: HEAD }], buyers: [], years })).ok).toBe(false);
    h.admin = false;
    await expect(historicalDryRun({ tabs: [{ tab: "A", text: HEAD }], buyers: [] })).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(checkTickets(serverId)).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("the ticket preview only reads", () => {
  const VIEW = "1024";
  const ticket = (n: number, parent: string, student: string) => ({ id: String(BigInt(n) << BigInt(22)), type: 0, name: `ticket-${n}`, parent_id: parent, permission_overwrites: [{ id: "100", type: 0, allow: "0", deny: VIEW }, { id: "700", type: 0, allow: VIEW, deny: "0" }, { id: "901", type: 1, allow: VIEW, deny: "0" }, { id: student, type: 1, allow: VIEW, deny: "0" }] });
  const channels = [{ id: "10", type: 4, name: "Tickets" }, { id: "11", type: 4, name: "Overflow" }, { id: "12", type: 4, name: "New" }, ...Array.from({ length: 11 }, (_, i) => ticket(i + 1, i % 2 ? "10" : "11", i === 0 ? "404" : "500")), ticket(99, "12", "500")];

  test("reads two categories, looks up only the rows shown, and never sends", async () => {
    (env as { DISCORD_BOT_TOKEN?: string }).DISCORD_BOT_TOKEN = "fake";
    vi.stubGlobal("fetch", async (url: string, init: { method: string }) => {
      const path = url.replace("https://discord.com/api/v10", "");
      h.calls.push(`${init.method} ${path}`);
      const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
      if (path === "/users/@me") return json({ id: "900", username: "bot" });
      if (path === "/guilds/100/channels") return json(channels);
      const m = /^\/guilds\/100\/members\/(\d+)$/.exec(path);
      if (m) return m[1] === "404" ? json({}, 404) : json({ roles: m[1] === "900" ? ["700", "701"] : [] });
      const c = channels.find((x) => path.startsWith(`/channels/${x.id}/messages`)) as ReturnType<typeof ticket>;
      return json([{ id: "1", author: { id: "901", username: "Ticket King", bot: true }, mentions: [{ id: c.permission_overwrites[3].id, username: "student" }] }]);
    });
    const before = await everything();
    const p = (await ticketPreview(serverId, 1))!;
    expect(p).toMatchObject({ total: 11, pages: 2, overflow: [{ name: "New", tickets: 1 }] });
    expect(p.rows).toHaveLength(10);
    expect(p.rows.every((r) => r.state === "ready")).toBe(true);
    expect(JSON.stringify(p)).not.toContain('"500"');
    expect(h.calls.filter((c) => c.includes("/messages"))).toHaveLength(10);
    expect(await checkEveryTicket(serverId)).toEqual({ ready: 10, confirm: 0, waiting: 0, left: 1, no: 0, unread: 0 });
    expect(h.calls.every((c) => c.startsWith("GET "))).toBe(true);
    expect(await everything()).toEqual(before);
    vi.unstubAllGlobals();
  });

  test("looks people up one at a time, waits when asked, and one bad ticket hides nothing else", async () => {
    let open = 0;
    let most = 0;
    let slow = 2;
    const noise = vi.spyOn(console, "error").mockImplementation(() => {});
    const people = Array.from({ length: 8 }, (_, i) => ticket(i + 1, "10", String(500 + i)));
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("https://discord.com/api/v10", "");
      const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
      if (path === "/users/@me") return json({ id: "900", username: "bot" });
      if (path === "/guilds/100/channels") return json([channels[0], channels[1], ...people]);
      const m = /^\/guilds\/100\/members\/(\d+)$/.exec(path);
      if (m) {
        most = Math.max(most, ++open);
        await new Promise((r) => setTimeout(r, 5));
        open--;
        if (m[1] === "503") return json({ message: "secret detail" }, 500);
        if (m[1] === "505" && slow-- > 0) return json({ retry_after: 0.01 }, 429);
        return json({ roles: m[1] === "900" ? ["700", "701"] : [] });
      }
      const c = people.find((x) => path.startsWith(`/channels/${x.id}/messages`))!;
      return json([{ id: "1", author: { id: "901", username: "Ticket King", bot: true }, mentions: [{ id: c.permission_overwrites[3].id, username: "student" }] }]);
    });
    const p = (await ticketPreview(serverId, 1))!;
    expect(most).toBe(1);
    expect(p.rows.map((r) => r.state).sort()).toEqual([...Array(7).fill("ready"), "unread"]);
    expect(p.rows.find((r) => r.state === "unread")).toMatchObject({ name: "ticket-4", student: null });
    expect(noise.mock.calls.flat().join(" ")).toBe("ticket preview, one ticket not read: Discord answered 500");
    slow = 0;
    expect(await checkEveryTicket(serverId)).toMatchObject({ ready: 7, unread: 1 });
    noise.mockRestore();
    vi.unstubAllGlobals();
  });
});
