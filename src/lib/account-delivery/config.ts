import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountDeliverySettings } from "@/lib/db/schema";
import { emailConfigured } from "@/lib/email/resend";
import { env } from "@/lib/env";

/**
 * Account delivery emails have two switches and need both: the server's
 * EMAIL_KINDS must name "account_delivery", and the owner must have turned
 * them on in the admin. Either one off means no delivery can be sent and no
 * private link can be opened. The server's half is read first, so while it is
 * closed nothing here touches the database.
 */
export const deliveryServerOn = () => emailConfigured("account_delivery");

export async function ownerSwitchOn(db: Database): Promise<boolean> {
  const [row] = await db.select({ enabled: accountDeliverySettings.enabled }).from(accountDeliverySettings).where(eq(accountDeliverySettings.id, "main"));
  return row?.enabled === true;
}

export async function deliveryEmailsOn(db: Database): Promise<boolean> {
  if (!deliveryServerOn()) return false;
  try {
    return await ownerSwitchOn(db);
  } catch {
    return false;
  }
}

export async function setOwnerSwitch(db: Database, enabled: boolean, userId: string, now = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  if (enabled && !deliveryServerOn()) return { ok: false, error: "These emails are still closed on the server, so they can't be turned on here yet." };
  const set = { enabled, updatedBy: userId, updatedAt: now };
  await db.insert(accountDeliverySettings).values({ id: "main", ...set }).onConflictDoUpdate({ target: accountDeliverySettings.id, set });
  return { ok: true };
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a private link works. A new one can be sent at any time. */
export const LINK_DAYS = 14;
export const LINK_MS = LINK_DAYS * DAY;
export const CODE_MS = 10 * MINUTE;
export const CODE_TRIES = 5;
export const CODES_PER_HOUR = 5;
/** After the code: how long the page stays open without asking again. */
export const SESSION_MS = 30 * MINUTE;
export const OPENS_PER_HOUR = 30;
/** A send with no answer after this long is treated as unclear. */
export const SETTLE_MS = 2 * MINUTE;
/** The provider recognises the same email for a day. After that a retry could reach the buyer twice, so it is refused. */
export const SAME_EMAIL_MS = 23 * 60 * MINUTE;

/**
 * The link's token, worked out from a server secret and never stored. That
 * lets a retry send the very same email, which is what keeps it from
 * arriving twice.
 */
export const linkToken = (linkId: string) => createHmac("sha256", env.AUTH_SECRET).update(`account-delivery-link:${linkId}`).digest("base64url");

/** The token sits after "#", so no browser sends it to a server, a log or another site. */
export const linkUrl = (token: string) => `${env.APP_URL}/account-access#${token}`;
export const guideUrl = () => `${env.APP_URL}/warm-up-guide`;
