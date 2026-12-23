import { describe, expect, test } from "vitest";
import { copyAllText, stockFieldsFor } from "@/lib/inventory/shared";

/** What a browser or phone does to decide whether copied text is one link. */
const asLink = (text: string) => {
  try {
    return new URL(text).href;
  } catch {
    return null;
  }
};
const VALUE: Record<string, string> = {
  username: "sample_student",
  contact: "sample@example.test",
  accountPassword: "Made-Up: pass/word #1",
  codeAccess: `https://codes.example.test/get?id=${"x".repeat(400)}&next=https%3A%2F%2Fexample.test`,
};
const rows = (o: { reviewStatus: string; contactKind: string | null; codeMethod: string | null }, without: string[] = []) =>
  stockFieldsFor(o)
    .filter((f) => !without.includes(f.field))
    .map((f) => ({ label: f.copyLabel, value: VALUE[f.field] }));

describe("Copy all text", () => {
  test("the old layout reads as one link, which is the bug", () => {
    const old = rows({ reviewStatus: "approved", contactKind: "email", codeMethod: "code_link" }).map((r) => `${r.label}: ${r.value}`).join("\n");
    expect(asLink(old)).toMatch(/^username:/);
  });

  test("a heading, then one label per line with the value unchanged", () => {
    expect(copyAllText(rows({ reviewStatus: "approved", contactKind: "email", codeMethod: "code_link" }))).toBe(
      ["Account details", `Username: ${VALUE.username}`, `Email: ${VALUE.contact}`, `Account password: ${VALUE.accountPassword}`, `Code retrieval link: ${VALUE.codeAccess}`].join("\n"),
    );
  });

  test("never one link, for every kind of account and whichever field comes first", () => {
    for (const reviewStatus of ["approved", "pending", "legacy_unverified"])
      for (const contactKind of ["email", "phone", null])
        for (const codeMethod of ["code_link", "mailbox_password", null])
          for (const without of [[], ["username"], ["username", "contact"]]) {
            const r = rows({ reviewStatus, contactKind, codeMethod }, without);
            const text = copyAllText(r);
            expect(asLink(text)).toBeNull();
            expect(text.split("\n").slice(1)).toEqual(r.map((x) => `${x.label}: ${x.value}`));
          }
  });
});
