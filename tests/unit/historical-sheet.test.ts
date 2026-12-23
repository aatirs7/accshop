import { describe, expect, test } from "vitest";
import { knownStatus, dateOrder, dryRun, parseCsv, readDate, readTab, refuse, type OrderRef } from "@/lib/historical/sheet";

const HEAD = "Date Delivered,Status,Warranty ends,Client,Delivered By";
const tab = (lines: string[], head = HEAD) => readTab("Main", [head, ...lines].join("\n"));

describe("what may come in", () => {
  test("the five headings, in any order, with the sheet's own row numbers", () => {
    const r = readTab("Main", 'Client,Status,Date Delivered,Delivered By,Warranty ends\r\n"Lee, Jo",Delivered,12/21/2026,Evan,1/4/2027\r\n,,,,\r\nSam,Replaced,12/22/2026,Millie,\r\n');
    expect(r.problems).toEqual([]);
    expect(r.empty).toBe(1);
    expect(r.rows).toEqual([
      { tab: "Main", row: 2, client: "Lee, Jo", status: "Delivered", added: "12/21/2026", by: "Evan", warranty: "1/4/2027" },
      { tab: "Main", row: 4, client: "Sam", status: "Replaced", added: "12/22/2026", by: "Millie", warranty: "" },
    ]);
  });

  test.each([
    ["an extra column", HEAD + ",Password", "12/21/2026,Delivered,1/4/2027,Sam,Evan,x"],
    ["a column with no heading", HEAD + ",", "12/21/2026,Delivered,1/4/2027,Sam,Evan,x"],
    ["a cell past the headings", HEAD, "12/21/2026,Delivered,1/4/2027,Sam,Evan,x"],
    ["a missing column", "Date Delivered,Status,Warranty ends,Client", "12/21/2026,Delivered,1/4/2027,Sam"],
    ["a heading twice", "Date Delivered,Status,Warranty ends,Client,Delivered By,Client", "12/21/2026,Delivered,1/4/2027,Sam,Evan,Sam"],
  ])("%s refuses the whole file", (_, head, line) => {
    const r = tab([line], head);
    expect(r.rows).toEqual([]);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  const at = "@";
  test.each([
    "sam" + at + "example.test",
    at + "samshop",
    "https://example.test/reset",
    "example.com/reset",
    "+1 (212) 555-0100",
    "2125550100",
    "Blue" + "Fox!29x",
    "Hunter" + "22",
    "samshop:" + "Hunter22",
    "samshop | " + "Hunter|22",
    "483920",
    "pw is on file",
    "backup code sent",
    "JBSWY3DPEHPK3PXPA2",
    "x".repeat(81),
    "two\nlines",
    "pin 4821-07",
    "code 12/34",
    "otp 48 2913",
    "pass code 12",
    "123-45-6789",
    "login 12/21/2026",
    "Sam 4821-07",
    "99/99/2026",
    "4821-07-33",
  ])("a cell like %j is refused", (v) => expect(refuse(v)).not.toBeNull());

  test.each(["", "Sam", "jay_2004", "Lee, Jo", "O'Neil (Tampa)", "Delivered", "Replaced 12/21/2026", "Mon 12/21/2026", "12/21", "Dec 14", "21st December 2026", "December 21st, 2026", "2/30/2026", "12/21/2026", "2026-12-21", "Dec 21, 2026", "12/21/2026 14:30:00", "Evan & Millie", "2026"])("a cell like %j is fine", (v) => expect(refuse(v)).toBeNull());

  test("the refused text is never repeated, only where it is", () => {
    const secret = "Blue" + "Fox!29x";
    const r = tab(["12/21/2026,Delivered,1/4/2027,Sam,Evan", `12/21/2026,${secret},1/4/2027,Sam,Evan`]);
    expect(r.rows).toEqual([]);
    expect(r.problems).toEqual([{ tab: "Main", row: 3, column: "Status", reason: "This cell looks like a password or a code." }]);
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(JSON.stringify(tab(["a,b,c,d,e,f"], HEAD + "," + secret))).not.toContain(secret);
  });

  test("quotes, commas and line breaks are read the way Google Sheets writes them", () => {
    expect(parseCsv('\uFEFFa,"b ""c"", d"\n"e\nf",')).toEqual([["a", 'b "c", d'], ["e\nf", ""]]);
  });
});

describe("dates are kept, never guessed", () => {
  test("a tab shows its own order, or stays unclear", () => {
    expect(dateOrder(["03/04/2026", "12/21/2026"])).toBe("month first");
    expect(dateOrder(["03/04/2026", "21/12/2026"])).toBe("day first");
    expect(dateOrder(["12/21/2026", "21/12/2026"])).toBeNull();
    expect(dateOrder(["03/04/2026"])).toBeNull();
  });
  test.each([
    ["03/04/2026", "month first", "2026-03-04"],
    ["03/04/2026", "day first", "2026-04-03"],
    ["03/04/2026", null, null],
    ["04/04/2026", null, "2026-04-04"],
    ["12/21/26", null, "2026-12-21"],
    ["2026-12-21", null, "2026-12-21"],
    ["Dec 21, 2026", null, "2026-12-21"],
    ["Monday, December 21, 2026", null, "2026-12-21"],
    ["21 Dec 2026", null, "2026-12-21"],
    ["Dec 21", null, null],
    ["12/21", "month first", null],
    ["02/30/2026", "month first", null],
    ["soon", null, null],
    ["", null, null],
  ] as const)("%j, %s", (v, order, day) => {
    const r = readDate(v, order);
    expect(r.day).toBe(day);
    expect(r.why === null).toBe(day !== null);
  });
});

describe("the dry run report", () => {
  const orders: OrderRef[] = [
    { id: "a", buyer: "Org", soldDay: "2026-10-01", units: 2 },
    { id: "b", buyer: "Org", soldDay: "2026-12-01", units: 5 },
    { id: "c", buyer: "Org", soldDay: "2026-12-10", units: 1 },
  ];
  const run = (lines: string[]) => {
    const t = tab(lines);
    expect(t.problems).toEqual([]);
    return dryRun([{ tab: "Main", ...t }], orders, [{ id: "u", orderId: "b", handedOverDay: "2026-12-20" }]);
  };

  test("one order is offered, two are not chosen between, none stays none, and nothing passes an order's units", () => {
    const r = run(["10/02/2026,Delivered,,Sam,Evan", "10/03/2026,Delivered,,Kim,Evan", "10/25/2026,Delivered,,Lee,Evan", "12/12/2026,Delivered,,Ann,Evan", "01/15/2026,Delivered,,Bo,Evan"]);
    expect(r.suggested.find((x) => x.order.id === "a")).toMatchObject({ rows: [{ row: 2 }, { row: 3 }], over: 1, short: 0 });
    expect(r.suggested.find((x) => x.order.id === "b")).toMatchObject({ rows: [], short: 5 });
    expect(r.severalOrders).toEqual([{ tab: "Main", row: 5, orders: 2 }]);
    expect(r.noOrder).toEqual([{ tab: "Main", row: 6 }]);
  });

  test("unknowns, repeats, odd statuses and possible units already here are listed, not changed", () => {
    const r = run(["12/21/2026,Delivered,01/04/2027,Sam,Evan", "12/21/2026,delivered,01/04/2027,sam,Evan", "12/21/2026,Gone,12/01/2026,,Evan", "soon,Delivered,,Lee,Evan"]);
    expect(r).toMatchObject({ read: 4, ready: 2 });
    expect(r.noClient).toEqual([{ tab: "Main", row: 4 }]);
    expect(r.repeats).toEqual([[{ tab: "Main", row: 2 }, { tab: "Main", row: 3 }]]);
    expect(r.warrantyBeforeAdded).toEqual([{ tab: "Main", row: 4 }]);
    expect(r.unclearAdded).toMatchObject([{ row: 5 }]);
    expect(r.unclearWarranty).toMatchObject([{ row: 5, why: "empty" }]);
    expect(r.statuses.filter((s) => !s.known).map((s) => s.text)).toEqual(["Gone"]);
    expect(r.maybeInAccshopp.map((x) => x.row)).toEqual([2, 3, 4]);
  });

  test("a status with a picture is read by its word, and its text stays as written", () => {
    for (const text of ["🟢 Delivered", "🟢Delivered", "Delivered ✅", " 🟢  delivered ", "✔️ Delivered"]) expect(knownStatus(text), text).toBe("Delivered");
    expect(knownStatus("🔴 Refunded")).toBe("Refunded");
    for (const text of ["🟢", "🟢 Delivered late", "Not Delivered", "🟢 Deliver3d", ""]) expect(knownStatus(text), text).toBeNull();
    // 55 lines with Client and Delivered By empty, as in the owner's main tab. Invented dates.
    const t = readTab("Main", [HEAD, ...Array.from({ length: 55 }, (_, i) => `12/${(i % 20) + 1}/2026,🟢 Delivered,1/${(i % 20) + 1}/2027,,`)].join("\n"));
    expect(t.problems).toEqual([]);
    expect(t.rows).toHaveLength(55);
    expect(t.rows[0]).toMatchObject({ status: "🟢 Delivered", client: "", by: "" });
    const r = dryRun([{ tab: "Main", ...t }], [], []);
    expect(r).toMatchObject({ read: 55, ready: 55, repeats: [], suggested: [] });
    expect(r.noClient).toHaveLength(55);
    expect(r.statuses).toEqual([{ text: "🟢 Delivered", rows: 55, known: true, readAs: "Delivered" }]);
    // A picture does not let anything else through.
    expect(readTab("Main", `${HEAD}\n12/1/2026,🟢 Kx9!pQ2z,1/1/2027,,`).problems).toHaveLength(1);
  });
  test("a tab without its headings is refused, and the main tab can go alone", () => {
    expect(readTab("Second", "12/1/2026,Delivered,1/1/2027,,").rows).toEqual([]);
    expect(dryRun([{ tab: "Main", ...readTab("Main", `${HEAD}\n12/1/2026,Delivered,1/1/2027,,`) }], [], []).tabs).toHaveLength(1);
  });
  test("a warranty end is never worked out from the date added", () => {
    const r = run(["12/21/2026,Delivered,,Sam,Evan"]);
    expect(r.unclearWarranty).toEqual([{ tab: "Main", row: 2, why: "empty" }]);
    expect(JSON.stringify(r)).not.toContain("2027");
  });
});
