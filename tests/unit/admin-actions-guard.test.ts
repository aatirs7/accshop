import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

/**
 * Anything exported from an action file can be called from outside, whatever
 * page it was written for, so each one asks who is there by itself.
 */
const DELEGATES: Record<string, string> = {
  // Says only whether the Ask box is switched on.
  "ask.ts askAvailable": "ANTHROPIC_API_KEY",
  "affiliates.ts approveAllPendingCommissions": "bulkMove(",
  "affiliates.ts markAffiliateCommissionsPaid": "bulkMove(",
  "slots.ts replaceFromOverview": "replaceAccountAction(",
};
test("every owner action checks for the owner itself", () => {
  let seen = 0;
  for (const f of readdirSync("src/actions/admin")) {
    const text = readFileSync(`src/actions/admin/${f}`, "utf8");
    for (const part of text.split(/^export (?=async function )/m).slice(1)) {
      const name = `${f} ${/^async function (\w+)/.exec(part)![1]}`;
      const body = part.split(/^}\r?$/m)[0];
      seen++;
      const via = DELEGATES[name];
      if (via) expect(body, name).toContain(via);
      else expect(body, name).toMatch(/await (requireAdmin|owner)\(\)/);
    }
  }
  expect(seen).toBeGreaterThan(80);
  const helper = readFileSync("src/actions/admin/affiliates.ts", "utf8").split("async function bulkMove(")[1].split(/^}\r?$/m)[0];
  expect(helper).toContain("await requireAdmin()");
});
