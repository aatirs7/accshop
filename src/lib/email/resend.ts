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
  "login_details", // the account's logins, sent by the team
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
