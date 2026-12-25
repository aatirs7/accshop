import { expect, test, vi } from "vitest";
import { expected, readDemand, shortBy, type AsidDemand } from "@/lib/feeds/asid-demand";

const kind = (k: Partial<AsidDemand["kinds"][number]>) => ({ kind: "tentative_wholesale", label: "Tentative wholesale", units: null, lines: 0, unknownLines: 0, oldLines: 0, asOf: null, needBy: null, ...k });
const good: AsidDemand = { v: 1, generatedAt: "2026-12-25T12:00:00.000Z", today: "2026-12-25", kinds: [kind({ units: 12, lines: 2, unknownLines: 1, oldLines: 1, asOf: "2026-12-20", needBy: "2026-12-28" }), kind({ kind: "family", label: "Family at cost" })] };
const KEY = "k".repeat(40);
const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test("reads what ASID sends, with the key, and never without one", async () => {
  const read = answer(good);
  expect(await readDemand(KEY, read)).toEqual(good);
  expect((read as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].headers.authorization).toBe(`Bearer ${KEY}`);
  const never = answer(good);
  expect(await readDemand(undefined, never)).toBeNull();
  expect(await readDemand("short", never)).toBeNull();
  expect(never).not.toHaveBeenCalled();
});
test("an answer that is wrong, refused or missing is no number, never zero", async () => {
  for (const bad of [{}, { ...good, v: 2 }, { ...good, kinds: [kind({ units: -1 })] }, { ...good, kinds: [kind({ units: 1.5 })] }]) expect(await readDemand(KEY, answer(bad))).toBeNull();
  expect(await readDemand(KEY, answer(good, 401))).toBeNull();
  expect(await readDemand(KEY, (async () => { throw new Error("down"); }) as unknown as typeof fetch)).toBeNull();
});
test("an unknown number stays unknown", () => {
  expect(expected(good)).toMatchObject({ units: 12, unknown: 1 });
  expect(expected({ ...good, kinds: [kind({ lines: 1, unknownLines: 1 })] })).toMatchObject({ units: null, unknown: 1 });
  expect(expected({ ...good, kinds: [kind({ units: 0, lines: 1 })] }).units).toBe(0);
  expect(expected({ ...good, kinds: [kind({})] }).lines).toEqual([]);
});
test("accounts already picked for an order are not needed twice", () => {
  const p = { stillToDeliver: 5, assignedUndelivered: 2, readyStock: 4, supplierUnitsOwed: 1 };
  expect(shortBy(p, 12)).toBe(10);
  expect(shortBy(p, 0)).toBe(0);
});
