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
export async function sendPortalCode(to: string, code: string): Promise<void> {
  const text = `Your ACCSHOP partner portal sign-in code is ${code}.\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email.`;
  if (!portalSenderConfigured()) {
    if (env.NODE_ENV === "production") return;
    console.log(`\n--- PORTAL SIGN-IN CODE (dev only) ---\nTo: ${to}\nCode: ${code}\n--------------------------------------\n`);
    return;
  }
  try {
    const resend = new Resend(env.PORTAL_RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: env.PORTAL_EMAIL_FROM!,
      to,
      subject: `Your sign-in code: ${code}`,
      text,
    });
    if (error) console.error("Portal sign-in email failed:", error.name);
  } catch (err) {
    console.error("Portal sign-in email failed:", err instanceof Error ? err.name : "unknown");
  }
}
