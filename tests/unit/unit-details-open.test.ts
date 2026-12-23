import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const open = vi.hoisted(() => vi.fn());
vi.mock("@/actions/portal", () => ({ portalOpenUnit: open }));

import { UnitDetails } from "@/components/portal/unit-details";
import { MASK } from "@/lib/inventory/shared";

/**
 * Opening the Details page opens the details, but only from the member's own
 * browser. The page the server makes (which a prefetch, a cache or a link
 * preview could hold) never asks for a value and never has one.
 */
describe("Details page before it is open in a browser", () => {
  const fields = [{ field: "username", label: "Username" }, { field: "accountPassword", label: "Account password" }];
  beforeEach(() => open.mockReset());

  test("the server's page asks for nothing and holds only the masks", () => {
    const html = renderToString(createElement(UnitDetails, { slotId: "unit-1", fields }));
    expect(open).not.toHaveBeenCalled();
    expect(html.split(MASK)).toHaveLength(fields.length + 1);
  });

  test("the owner's preview says it never opens and its button is off", () => {
    const html = renderToString(createElement(UnitDetails, { slotId: null, fields }));
    expect(open).not.toHaveBeenCalled();
    expect(html).toContain("Preview only. Details never open here.");
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});
