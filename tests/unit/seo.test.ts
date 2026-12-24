import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { productData, publicPage } from "@/lib/seo";

const root = "src/app/(marketing)";
const base = { name: "Sample", description: "A sample", url: "https://shop.example.test/accounts/x", image: null, priceCents: 55000 };

describe("search setup", () => {
  test("every public page has its own title, description and main address", () => {
    const pages = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const seen = pages.map((d) => /publicPage\("(.+?)", "(.+?)", "(.+?)"\)/.exec(readFileSync(`${root}/${d}/page.tsx`, "utf8")));
    seen.forEach((m, i) => expect(m?.[1], pages[i]).toBe(`/${pages[i]}`));
    expect(new Set(seen.map((m) => m![2])).size).toBe(pages.length);
    expect(new Set(seen.map((m) => m![3])).size).toBe(pages.length);
    for (const m of seen) expect(m![3]).not.toMatch(/[\u2013\u2014$]|in stock|guarantee|trusted/i);
    expect(publicPage("/x", "T", "D").alternates).toEqual({ canonical: "/x" });
  });
  test("stock is never mentioned, and the price is the real one", () => {
    const d = JSON.parse(productData(base));
    expect(d.offers).toMatchObject({ price: "550.00", priceCurrency: "USD" });
    expect(productData(base)).not.toMatch(/availability|stock|order/i);
    expect(d.aggregateRating).toBeUndefined();
  });
  test("words from the admin can't close the script", () => {
    const s = productData({ ...base, description: "</script><b>" });
    expect(s).not.toContain("<");
    expect(JSON.parse(s).description).toBe("</script><b>");
  });
});
