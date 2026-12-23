import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// The owner's pages and actions. Discord and every person are made up.
const h = vi.hoisted(() => {
  process.env.PARTNER_PORTAL = "on";
  process.env.DISCORD_BOT_TOKEN = "made-up-bot-token";
  return { db: null as unknown as Database, session: null as null | { user: { id: string; role: string; email: string } } };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

import { renderToStaticMarkup } from "react-dom/server";
import * as actions from "@/actions/admin/delivery";
import DeliveryPage from "@/app/admin/support/delivery/page";
import PreviewPage from "@/app/admin/support/delivery-preview/page";
import { env } from "@/lib/env";
import { deliveryOn } from "@/lib/delivery/config";
import { CAT, dumpEverything, makeWorld, PERSON, type World } from "../fixtures/delivery-world";

let w: World;
let db: Database;
const everyAction = (): [string, () => Promise<unknown>][] => [
  ["switch", () => actions.switchDelivery("claims", true)],
  ["assign", () => actions.assignTicketCategory(w.server.id, CAT.main, w.orgB)],
  ["compare", () => actions.compareTicketsNow()],
  ["open", () => actions.openUnclearTicket(w.server.id, w.tickets.sam)],
  ["confirm", () => actions.confirmTicketStudent({ serverId: w.server.id, channelId: w.tickets.sam, discordUserId: PERSON.sam, evidenceHash: "x" })],
  ["take back", () => actions.takeBackConfirmation("x")],
  ["stop", () => actions.stopSend("x")],
];

beforeEach(async () => {
  w = await makeWorld();
  db = h.db = w.db;
  h.session = { user: { id: w.admin, role: "admin", email: "owner@example.test" } };
  Object.assign(env, { TICKET_COMPARISON: "on", UNIT_CLAIMS: "on", PARTNER_DISTRIBUTION: "on" });
  vi.stubGlobal("fetch", w.discord.fetch);
}, 60_000);
afterEach(() => vi.unstubAllGlobals());

describe("who and when", () => {
  test("nobody but an admin: no page, no action, no change", async () => {
    const before = await dumpEverything(db);
    for (const session of [null, { user: { id: "x", role: "customer", email: "x@example.test" } }]) {
      h.session = session;
      for (const [name, run] of everyAction()) await expect(run(), name).rejects.toThrow();
      await expect(DeliveryPage()).rejects.toThrow();
      await expect(PreviewPage()).rejects.toThrow();
    }
    expect(await dumpEverything(db)).toBe(before);
    expect(w.discord.requests).toEqual([]);
  });

  test("closed on the server: no setup page, every action refuses, nothing is read or changed", async () => {
    Object.assign(env, { TICKET_COMPARISON: "", UNIT_CLAIMS: "", PARTNER_DISTRIBUTION: "" });
    const before = await dumpEverything(db);
    await expect(DeliveryPage()).rejects.toThrow(/404|NOT_FOUND/);
    for (const [name, run] of everyAction()) expect(await run(), name).toMatchObject({ ok: false });
    expect(await dumpEverything(db)).toBe(before);
    expect(w.discord.requests).toEqual([]);
  });

  test("the preview works with everything off, is labelled, and touches neither the database nor Discord", async () => {
    Object.assign(env, { TICKET_COMPARISON: "", UNIT_CLAIMS: "", PARTNER_DISTRIBUTION: "" });
    const before = await dumpEverything(db);
    h.db = new Proxy({}, { get: () => { throw new Error("The preview used the database"); } }) as Database;
    const html = renderToStaticMarkup(await PreviewPage());
    expect(html).toContain("Every person, ticket and detail here is invented");
    expect(html).toContain("One message in the ticket");
    expect(await dumpEverything(db)).toBe(before);
    expect(w.discord.requests).toEqual([]);
  });
});

test("the owner turns it on, assigns, compares, confirms and takes it back, all on record", async () => {
  expect(await actions.compareTicketsNow()).toMatchObject({ ok: false });
  expect(await actions.switchDelivery("comparison", true)).toEqual({ ok: true });
  expect(await deliveryOn(db, "comparison")).toBe(true);
  expect(await deliveryOn(db, "claims")).toBe(false);

  expect(await actions.assignTicketCategory(w.server.id, CAT.loose, w.orgA)).toMatchObject({ ok: false });
  expect(await actions.assignTicketCategory(w.server.id, CAT.other, "nobody")).toMatchObject({ ok: false });
  expect(await actions.assignTicketCategory(w.server.id, CAT.other, w.orgA)).toEqual({ ok: true });
  expect(await actions.assignTicketCategory(w.server.id, CAT.other, "")).toEqual({ ok: true });
  expect((await db.select().from(s.partnerTicketCategories)).map((c) => c.categoryId).sort()).toEqual([CAT.main, CAT.overflow]);

  w.discord.allow(w.tickets.sam, PERSON.lee);
  expect(await actions.compareTicketsNow()).toMatchObject({ ok: true, counts: { checked: 2, new: 2 } });
  const html = renderToStaticMarkup(await DeliveryPage());
  expect(html).toContain("tickets that need you, 1");
  expect(html).toContain("ticket-sam");

  const c = await actions.openUnclearTicket(w.server.id, w.tickets.sam);
  if (!c.ok) throw new Error(c.error);
  expect(await actions.confirmTicketStudent({ serverId: w.server.id, channelId: w.tickets.sam, discordUserId: PERSON.sam, evidenceHash: c.ticket.evidenceHash })).toEqual({ ok: true });
  const [row] = await db.select().from(s.ticketConfirmations);
  const after = renderToStaticMarkup(await DeliveryPage());
  expect(after).toContain("tickets that need you, 0");
  expect(after).toContain(`Discord ID ${PERSON.sam}`);
  expect(await actions.takeBackConfirmation(row.id)).toEqual({ ok: true });
  expect((await db.select().from(s.auditLogs)).map((a) => a.action)).toEqual(expect.arrayContaining(["delivery.switched_on", "delivery.category_assigned", "delivery.student_confirmed", "delivery.confirmation_taken_back"]));
});
