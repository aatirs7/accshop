import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "@react-email/components";
import { AppPaymentInstructionsEmail, CredentialsReadyEmail, OrderConfirmationEmail, ZelleInstructionsEmail } from "@/lib/email/templates";

// Nothing here leaves the machine: the provider is a stand-in.
const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

const fakeKey = ["re", "fixture"].join("_");
async function load(vars: Record<string, string>) {
  vi.resetModules();
  send.mockReset().mockResolvedValue({ data: { id: "x" }, error: null });
  for (const k of ["RESEND_API_KEY", "PORTAL_RESEND_API_KEY", "EMAIL_KINDS", "EMAIL_FROM"]) vi.stubEnv(k, vars[k]);
  vi.stubEnv("NODE_ENV", vars.NODE_ENV ?? "production");
  vi.stubEnv("SUPPORT_EMAIL", "help@example.test");
  const m = await import("@/lib/email/resend");
  // The settings are read once, above. React itself must not change mode halfway.
  vi.stubEnv("NODE_ENV", "test");
  return m;
}
const mail = { to: "buyer@example.test", subject: "s", react: CredentialsReadyEmail({ orderCode: "ACC-TEST1", statusUrl: "https://shop.example.test" }), text: "private words" };
const from = "Shop <orders@example.test>";
afterEach(() => vi.unstubAllEnvs());
vi.spyOn(console, "info").mockImplementation(() => {});

describe("each kind of email has its own switch", () => {
  test("a key alone starts nothing", async () => {
    const m = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: from });
    for (const kind of m.EMAIL_KINDS) {
      expect(m.emailConfigured(kind)).toBe(false);
      expect(await m.sendEmail({ ...mail, kind })).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
  });
  test("the portal sender key works for the shop too, but only for the kinds switched on", async () => {
    const off = await load({ PORTAL_RESEND_API_KEY: fakeKey, EMAIL_FROM: from });
    expect(off.EMAIL_KINDS.filter(off.emailConfigured)).toEqual([]);
    const m = await load({ RESEND_API_KEY: "", PORTAL_RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "team" });
    expect(m.EMAIL_KINDS.filter(m.emailConfigured)).toEqual(["team"]);
  });
  test("order emails can be on while offers, sign-in links and logins stay off", async () => {
    const m = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "order, ready" });
    expect(m.EMAIL_KINDS.filter(m.emailConfigured)).toEqual(["order", "ready"]);
    expect(await m.sendEmail({ ...mail, kind: "order", once: "order-paid/1" })).toBe(true);
    expect(send.mock.calls[0][0]).toMatchObject({ from, to: mail.to, replyTo: "help@example.test" });
    expect(send.mock.calls[0][0].html).toMatch(/^<!DOCTYPE html[\s\S]*ACC-TEST1/);
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: "order-paid/1" });
    for (const kind of ["welcome_offer", "sign_in", "account_delivery"] as const) expect(await m.sendEmail({ ...mail, kind })).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
  test("a tracked email tells sent, refused and unclear apart, and stays shut while its kind is off", async () => {
    const off = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "order,ready" });
    const one = { ...mail, kind: "account_delivery" as const, once: "k/1" };
    expect(await off.sendTracked(one)).toEqual({ state: "refused", error: "not_switched_on" });
    expect(send).not.toHaveBeenCalled();
    const m = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "order,ready,account_delivery" });
    expect(await m.sendTracked(one)).toEqual({ state: "sent", id: "x" });
    expect(send.mock.calls[0]).toMatchObject([{ from, to: mail.to, replyTo: "help@example.test" }, { idempotencyKey: "k/1" }]);
    const silent = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockResolvedValue({ data: null, error: { name: "validation_error" } });
    expect(await m.sendTracked(one)).toMatchObject({ state: "refused" });
    for (const name of ["application_error", "internal_server_error", "concurrent_idempotent_requests", "invalid_idempotent_request"]) {
      send.mockResolvedValue({ data: null, error: { name } });
      expect(await m.sendTracked(one)).toEqual({ state: "uncertain", error: name });
    }
    send.mockRejectedValue(new Error("socket"));
    expect(await m.sendTracked(one)).toMatchObject({ state: "uncertain" });
    expect(JSON.stringify(silent.mock.calls)).not.toContain(mail.to);
    silent.mockRestore();
  });
  test("how to pay goes out once per order and payment app, also when the step is repeated", async () => {
    await load({ PORTAL_RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "order,ready" });
    const { getProvider } = await import("@/lib/payments/provider");
    const order = { id: "o1", orderCode: "ACC-TEST1", totalCents: 55000, customerEmail: mail.to } as never;
    await getProvider("paypal").initiate(order);
    await getProvider("paypal").initiate(order);
    await getProvider("venmo").initiate(order);
    expect(send.mock.calls.map((c) => c[1])).toEqual(["paypal", "paypal", "venmo"].map((app) => ({ idempotencyKey: `order-pay/o1/${app}` })));
  });
  test("the provider's shared test address can't serve buyers", async () => {
    const m = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: "Shop <onboarding@resend.dev>", EMAIL_KINDS: "order" });
    expect(m.emailConfigured("order")).toBe(false);
  });
  test("a refused or broken send answers false, never throws and never logs the text", async () => {
    const m = await load({ RESEND_API_KEY: fakeKey, EMAIL_FROM: from, EMAIL_KINDS: "order" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockResolvedValueOnce({ data: null, error: { name: "validation_error", message: mail.to } });
    expect(await m.sendEmail({ ...mail, kind: "order" })).toBe(false);
    send.mockRejectedValueOnce(new Error(mail.text));
    expect(await m.sendEmail({ ...mail, kind: "order" })).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private words|buyer@/);
    log.mockRestore();
  });
});

describe("what the emails say", () => {
  const link = "https://shop.example.test/checkout/success?oc=ACC-TEST1";
  const text = async (el: React.ReactElement) => (await render(el, { plainText: true })).replace(/\s+/g, " ");
  const paid = (estimate: string | null) => text(OrderConfirmationEmail({ orderCode: "ACC-TEST1", item: "2× Sample account", totalFormatted: "$1,100.00", estimate, statusUrl: link }));
  test("payment received: amount, code, estimate and a link that needs no sign-in", async () => {
    const t = await paid("1 to 5 days after payment");
    for (const s of ["$1,100.00", "2× Sample account", "ACC-TEST1", "1 to 5 days after payment", "not a guarantee", link]) expect(t).toContain(s);
    expect(t).not.toContain("/dashboard");
  });
  test("an order without an estimate gets none", async () => {
    expect(await paid(null)).not.toMatch(/estimate|null/i);
  });
  test("the warranty starts at the handover, not before", async () => {
    const ready = await text(CredentialsReadyEmail({ orderCode: "ACC-TEST1", statusUrl: link }));
    expect(ready).toContain("starts when we send your login details");
    expect(ready).not.toMatch(/starts now|shown once|View credentials/);
  });
  test("no long dashes and no old address", async () => {
    const pay = { orderCode: "ACC-TEST1", totalFormatted: "$550.00", instructionsUrl: link };
    const all = await Promise.all([paid("within 24 hours of payment"), text(CredentialsReadyEmail({ orderCode: "A", statusUrl: link })), text(ZelleInstructionsEmail({ ...pay, recipientName: "Sample", recipientHandle: "pay@example.test" })), text(AppPaymentInstructionsEmail({ ...pay, methodLabel: "PayPal", noteLabel: "note", payUrl: "https://pay.example.test" }))]);
    for (const t of all) expect(t).not.toMatch(/[\u2013\u2014]|resend\.dev/);
  });
});
