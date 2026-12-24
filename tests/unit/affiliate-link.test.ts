import { beforeAll, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as s from "@/lib/db/schema";
import type { Database } from "@/lib/db";

// Opening links in a browser that may already hold another affiliate's code.
const h = vi.hoisted(() => ({ db: null as unknown as Database }));
vi.mock("@/lib/db", () => ({ get db() { return h.db; } }));
import { GET } from "@/app/r/[code]/route";
import { proxy } from "@/proxy";

const B = "http://localhost";
const req = (path: string, saved?: string, method = "GET") => new NextRequest(new URL(path, B), { method, headers: { "sec-fetch-dest": "document", ...(saved ? { cookie: `acc_aff=${saved}` } : {}) } });
const visitR = (path: string, saved?: string) => GET(req(path, saved), { params: Promise.resolve({ code: decodeURIComponent(new URL(path, B).pathname.split("/")[2]) }) });
/** Follows the shop's own redirects as a browser would. Returns the page reached and the code saved in the end. */
async function open(path: string, saved?: string) {
  let at = path, code = saved;
  for (let hop = 0; hop < 6; hop++) {
    const url = new URL(at, B);
    const res = url.pathname.startsWith("/r/") ? await visitR(at, code) : proxy(req(at, code));
    code = res.cookies.get("acc_aff")?.value ?? code;
    const to = res.headers.get("location");
    if (!to) return { page: at, code };
    expect(new URL(to).origin).toBe(B);
    at = to.slice(B.length);
  }
  throw new Error("redirect loop");
}

beforeAll(async () => {
  h.db = drizzle(new PGlite(), { schema: s }) as unknown as Database;
  await migrate(h.db as never, { migrationsFolder: "drizzle" });
  const people = await h.db.insert(s.users).values(["a", "b", "c", "d"].map((n) => ({ email: `al-${n}@example.test` }))).returning();
  await h.db.insert(s.affiliates).values([{ userId: people[0].id, code: "GOOD", status: "active" }, { userId: people[1].id, code: "OTHER", status: "active" }, { userId: people[2].id, code: "GONE", status: "suspended" }] as never);
  await h.db.insert(s.partners).values({ userId: people[3].id, businessName: "Coach", status: "approved", referralCode: "COACH" });
}, 120_000);

describe("a saved code and a new link", () => {
  test.each(["/accounts", "/accounts/some-tier?variant=v1", "/checkout/some-tier?variant=v1", "/"])("on %s only a real code replaces the saved one", async (page) => {
    const link = (code: string) => `${page}${page.includes("?") ? "&" : "?"}code=${code}`;
    for (const bad of ["NOBODY", "GONE"]) expect(await open(link(bad), "GOOD")).toEqual({ page, code: "GOOD" });
    for (const good of ["OTHER", "COACH"]) expect(await open(link(good), "GOOD")).toEqual({ page, code: good });
  });

  test("a /r/ link follows the same rule", async () => {
    expect((await open("/r/GONE", "GOOD")).code).toBe("GOOD");
    expect((await open("/r/NOBODY", "GOOD")).code).toBe("GOOD");
    expect((await open("/r/OTHER", "GOOD")).code).toBe("OTHER");
  });

  test("with nothing saved, or the same code, links work in one step as before", () => {
    for (const saved of [undefined, "GOOD"]) {
      const res = proxy(req("/accounts/some-tier?code=GOOD", saved));
      expect(res.headers.get("location")).toBe(`${B}/accounts/some-tier`);
      expect(res.cookies.get("acc_aff")?.value).toBe("GOOD");
    }
  });

  test("a form post is never redirected and never changes the saved code", () => {
    const res = proxy(req("/checkout/some-tier?code=NOBODY", "GOOD", "POST"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("acc_aff")).toBeUndefined();
  });

  test("the way back never leaves the shop", async () => {
    for (const to of ["https://evil.example", "//evil.example", "/\\evil.example", "\\\\evil.example", "/r/OTHER", "/api/visit", "javascript:alert(1)", "/\t/evil.example"]) {
      expect((await visitR(`/r/OTHER?to=${encodeURIComponent(to)}`)).headers.get("location")).toBe(`${B}/accounts`);
    }
  });
});
