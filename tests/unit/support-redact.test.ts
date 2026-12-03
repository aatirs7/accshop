import { describe, expect, it } from "vitest";
import { looksSensitive, redact } from "../../src/lib/support/redact";

describe("support bot redaction", () => {
  it("removes passwords given in common forms", () => {
    expect(redact("password: Hunter2!x")).toBe("password: [password removed]");
    expect(redact("my pw is abc123")).toBe("my pw is [password removed]");
    expect(redact("login - user99")).toBe("login - [password removed]");
  });

  it("removes emails, phone numbers and verification codes", () => {
    expect(redact("it was sent to jane.doe@gmail.com")).toBe("it was sent to [email removed]");
    expect(redact("call me 555-123-4567")).not.toContain("4567");
    expect(redact("the code is 482913")).toBe("the code is [code removed]");
    expect(redact("code 4829")).toBe("code [code removed]");
  });

  it("keeps years, prices and follower counts", () => {
    expect(redact("since 2026 I paid $1500 for 5000 followers")).toBe("since 2026 I paid $1500 for 5000 followers");
  });

  it("flags text that carries a secret", () => {
    expect(looksSensitive("the code is 482913")).toBe(true);
    expect(looksSensitive("open the app and log out first")).toBe(false);
  });
});
