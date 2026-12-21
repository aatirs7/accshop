import { Resend } from "resend";
import { env } from "@/lib/env";
import { portalSenderConfigured } from "./config";

/**
 * Sends a portal sign-in code through the portal's own sender
 * (PORTAL_RESEND_API_KEY and PORTAL_EMAIL_FROM). It never uses the shop's
 * RESEND_API_KEY, so turning portal codes on does not turn on order, magic
 * link or credential emails. On a developer's machine without a sender the
 * code is printed to the server console; in production without a sender
 * nothing is sent and nothing is printed (codes are refused before this).
 */
/** The message sent for a sign-in code; the reply-to is added only when set. */
export function portalCodeEmail(to: string, code: string) {
  return {
    from: env.PORTAL_EMAIL_FROM!,
    to,
    subject: `Your sign-in code: ${code}`,
    text: `Your ACCSHOPP partner portal sign-in code is ${code}.\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email.`,
    ...(env.PORTAL_EMAIL_REPLY_TO ? { replyTo: env.PORTAL_EMAIL_REPLY_TO } : {}),
  };
}

export async function sendPortalCode(to: string, code: string): Promise<void> {
  if (!portalSenderConfigured()) {
    if (env.NODE_ENV === "production") return;
    console.log(`\n--- PORTAL SIGN-IN CODE (dev only) ---\nTo: ${to}\nCode: ${code}\n--------------------------------------\n`);
    return;
  }
  try {
    const resend = new Resend(env.PORTAL_RESEND_API_KEY);
    const { error } = await resend.emails.send(portalCodeEmail(to, code));
    if (error) console.error("Portal sign-in email failed:", error.name);
  } catch (err) {
    console.error("Portal sign-in email failed:", err instanceof Error ? err.name : "unknown");
  }
}
