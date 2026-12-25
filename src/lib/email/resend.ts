import { render } from "@react-email/components";
import { Resend } from "resend";
import type { ReactElement } from "react";
import { env } from "@/lib/env";

/**
 * Every kind of email the shop can send. In production a kind stays off until
 * EMAIL_KINDS names it, so switching on order emails does not also start
 * offers, sign-in links or login details.
 */
export const EMAIL_KINDS = [
  "order", // how to pay, payment received
  "ready", // the account is prepared
  "account_delivery", // a private link to the accounts, and the code that opens it. Never a login.
  "sign_in",
  "claim",
  "welcome_offer",
  "partner",
  "team", // alerts to the admins
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

// The shop owner's own sending key may already be here for portal codes. A key
// alone sends nothing: each kind still has to be named in EMAIL_KINDS.
const key = env.RESEND_API_KEY || env.PORTAL_RESEND_API_KEY;
const resend = key ? new Resend(key) : null;
const on = new Set(env.EMAIL_KINDS.split(",").map((k) => k.trim()));
/** Resend's shared test address only reaches the account's own inbox, so it can't serve buyers. */
const realSender = !env.EMAIL_FROM.includes("@resend.dev");

/** Whether this kind can be sent. Check before anything that depends on one arriving. */
export const emailConfigured = (kind: EmailKind) => !!resend && realSender && on.has(kind);

/** What became of one email. Unclear: no answer came back, so it may or may not have gone out. */
export type SendOutcome = { state: "sent"; id: string | null } | { state: "refused"; error: string } | { state: "uncertain"; error: string };

/** These say nothing about whether an earlier try went out. Every other error is a clear no. */
const UNCLEAR = new Set(["application_error", "internal_server_error", "concurrent_idempotent_requests", "invalid_idempotent_request"]);

/**
 * For an email whose record has to be exact. `once` is required: the same key
 * with the same content within a day is one email, however often it is tried.
 * Unlike sendEmail there is no console fallback, because the link is private.
 */
export async function sendTracked(opts: { kind: EmailKind; to: string; subject: string; react: ReactElement; text: string; once: string }): Promise<SendOutcome> {
  if (!resend || !emailConfigured(opts.kind)) return { state: "refused", error: "not_switched_on" };
  try {
    const { data, error } = await resend.emails.send(
      { from: env.EMAIL_FROM, to: opts.to, replyTo: env.SUPPORT_EMAIL, subject: opts.subject, html: await render(opts.react), text: opts.text },
      { idempotencyKey: opts.once },
    );
    if (!error) return { state: "sent", id: data?.id ?? null };
    console.error("Email send failed:", opts.kind, error.name);
    return { state: UNCLEAR.has(error.name) ? "uncertain" : "refused", error: error.name };
  } catch (err) {
    const name = err instanceof Error ? err.name : "unknown";
    console.error("Email send failed:", opts.kind, name);
    return { state: "uncertain", error: name };
  }
}

/**
 * Transactional email wrapper. Email failure must never block a payment or
 * fulfillment transition: errors are logged, not thrown, and the answer says
 * whether it was handed over. On a developer's machine without a key, emails
 * are printed to the console (including magic links, which is how you sign in
 * locally).
 */
export async function sendEmail(opts: {
  kind: EmailKind;
  to: string;
  subject: string;
  react: ReactElement;
  text: string;
  /** Same key within a day means the same email, so a retry can't send it twice. */
  once?: string;
}): Promise<boolean> {
  if (!resend && env.NODE_ENV !== "production") {
    console.log(
      `\n--- EMAIL (dev fallback) ---\nTo: ${opts.to}\nSubject: ${opts.subject}\n${opts.text}\n----------------------------\n`,
    );
    return true;
  }
  // The text can hold account logins and sign-in links, so it is never printed here.
  if (!resend || !emailConfigured(opts.kind)) {
    console.info(`Email not sent: "${opts.kind}" emails are not switched on.`);
    return false;
  }
  try {
    const { error } = await resend.emails.send(
      {
        from: env.EMAIL_FROM,
        to: opts.to,
        replyTo: env.SUPPORT_EMAIL,
        subject: opts.subject,
        html: await render(opts.react),
        text: opts.text,
      },
      opts.once ? { idempotencyKey: opts.once } : undefined,
    );
    if (error) console.error("Email send failed:", opts.kind, error.name);
    return !error;
  } catch (err) {
    console.error("Email send failed:", opts.kind, err instanceof Error ? err.name : "unknown");
    return false;
  }
}
