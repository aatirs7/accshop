import { expect, test } from "vitest";
import { whatsappLink } from "@/lib/whatsapp";

test("only a full number with its country code makes a link", () => {
  expect(whatsappLink("+1 (555) 010-0199")).toBe("https://wa.me/15550100199");
  for (const bad of ["", " ", "555 010 0199", "15550100199", "+0555010019", "+123", "+1555010019912345", "+1 555 CALL NOW", "javascript:alert(1)"]) expect(whatsappLink(bad), bad).toBeNull();
});
