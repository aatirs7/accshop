import { env } from "@/lib/env";

/**
 * Partner portal switches, read on the server only. Each is off unless set to
 * exactly "on", so "true", "1", "false" or a typo all leave it off.
 */
export function portalOn(): boolean {
  return env.PARTNER_PORTAL === "on";
}

/** A portal-only email sender is configured (key and a from address). */
export function portalSenderConfigured(): boolean {
  return Boolean(env.PORTAL_RESEND_API_KEY && env.PORTAL_EMAIL_FROM);
}

/**
 * Whether a member can ask for an emailed sign-in code. Needs the portal, the
 * email-code switch and, in production, a portal sender. On a developer's
 * machine without a sender the code is printed to the server console instead
 * (the same convention as the shop's other emails); that never happens in
 * production.
 */
export function emailCodesAvailable(): boolean {
  if (!portalOn() || env.PARTNER_PORTAL_EMAIL_CODES !== "on") return false;
  if (portalSenderConfigured()) return true;
  return env.NODE_ENV !== "production";
}

export const PORTAL_CODE_TTL_MS = 10 * 60 * 1000;
export const PORTAL_CODE_MAX_ATTEMPTS = 5;
export const PORTAL_CODES_PER_HOUR = 5;
/** "Trust this device": signed in for 30 days. */
export const PORTAL_TRUSTED_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/** Not trusted (a shared or borrowed device): signed in for 12 hours. */
export const PORTAL_SESSION_MS = 12 * 60 * 60 * 1000;
/** A trusted device unused for 14 days is signed out. */
export const PORTAL_IDLE_MS = 14 * 24 * 60 * 60 * 1000;
