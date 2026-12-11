import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptCredential } from "@/lib/crypto/credentials";

// A saved Blitz row (test key material only), as the CRM box would store it.
const enc = encryptCredential(
  { fields: [{ label: "apiKey", value: "bk_live_testtesttest" }, { label: "webhookSecret", value: "" }] },
  "payment-settings:blitz",
);
const row = {
  id: "blitz",
  enabled: true,
  processor: "STRIPE",
  keyHint: "…test",
  keyMode: "live",
  hasWebhookSecret: false,
  updatedAt: new Date(),
  secretCiphertext: enc.ciphertext,
  secretIv: enc.iv,
  secretAuthTag: enc.authTag,
  keyVersion: enc.keyVersion,
};

vi.mock("@/lib/db", () => ({
  db: { query: { paymentSettings: { findFirst: async () => row } } },
}));
vi.mock("@/lib/env", () => ({ env: { APP_URL: "https://accshopp.com", CREDENTIAL_KEY_VERSION: 1 } }));
vi.mock("@/lib/push/send", () => ({ sendPushToAdmins: async () => {} }));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));
vi.mock("@/lib/payments/mark-paid", () => ({ markOrderPaid: async () => ({}) }));

const { createBlitzCheckout, BlitzError } = await import("@/lib/payments/blitz");

type Call = { provider: string; idempotencyKey: string };
let calls: Call[];

function mockFetch(respond: (provider: string) => { status: number; body: unknown }) {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ provider: body.provider, idempotencyKey: body.idempotencyKey });
    const r = respond(body.provider);
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
}

beforeEach(() => {
  calls = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

const order = { orderCode: "AS-1234", totalCents: 55000 };

describe("createBlitzCheckout", () => {
  it("uses the chosen processor when Blitz accepts it", async () => {
    mockFetch(() => ({ status: 200, body: { success: true, data: { orderId: "o1", redirectUrl: "https://pay/1" } } }));
    const r = await createBlitzCheckout(order);
    expect(r).toEqual({ url: "https://pay/1", orderId: "o1" });
    expect(calls).toEqual([{ provider: "STRIPE", idempotencyKey: "AS1234a55000" }]);
  });

  it("falls back to the other processor on 409 with its own idempotency key", async () => {
    mockFetch((p) =>
      p === "STRIPE"
        ? { status: 409, body: { message: "Card checkout is not currently available" } }
        : { status: 200, body: { data: { orderId: "o2", redirectUrl: "https://pay/2" } } },
    );
    const r = await createBlitzCheckout(order);
    expect(r.orderId).toBe("o2");
    expect(calls.map((c) => c.provider)).toEqual(["STRIPE", "PAYPAL"]);
    expect(calls[1].idempotencyKey).toBe("AS1234a55000pP");
  });

  it("does not fall back on other errors", async () => {
    mockFetch(() => ({ status: 401, body: { message: "bad key" } }));
    await expect(createBlitzCheckout(order)).rejects.toBeInstanceOf(BlitzError);
    expect(calls).toHaveLength(1);
  });
});
