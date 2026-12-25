import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountDeliveryLinks } from "@/lib/db/schema";

/**
 * What the email service reports after it accepted an email. "Sent" only ever
 * meant accepted; this says whether it arrived. It is kept beside the send and
 * changes nothing about a delivery, its dates or its link. Opens and clicks
 * are not asked for and are ignored.
 */
const ARRIVAL: Record<string, "delayed" | "arrived" | "bounced" | "complained"> = {
  "email.delivery_delayed": "delayed",
  "email.delivered": "arrived",
  "email.bounced": "bounced",
  // Accepted, and then not sent: the address is blocked after an earlier bounce, or sending failed.
  "email.suppressed": "bounced",
  "email.failed": "bounced",
  "email.complained": "complained",
};
/** Reports can come late or in the wrong order. Each one only replaces what comes before it here. */
const RANK = ["delayed", "arrived", "bounced", "complained"] as const;
const TOLERANCE_S = 5 * 60;

/** The service signs "id.timestamp.body". A wrong, old or missing signature is refused. */
export function signedByService(secret: string, headers: Headers, body: string, now = new Date()): boolean {
  const [id, at, given] = ["svix-id", "svix-timestamp", "svix-signature"].map((h) => headers.get(h) ?? "");
  if (!id || !/^\d{1,12}$/.test(at) || Math.abs(now.getTime() / 1000 - Number(at)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (key.length < 16) return false;
  const want = createHmac("sha256", key).update(`${id}.${at}.${body}`).digest();
  return given.split(" ").some((part) => {
    const [version, value] = part.split(",");
    const got = Buffer.from(value ?? "", "base64");
    return version === "v1" && got.length === want.length && timingSafeEqual(got, want);
  });
}

/** True when it belonged to a delivery email and said something new. */
export async function recordArrival(db: Database, event: unknown): Promise<"bounced" | "complained" | "noted" | null> {
  const e = event as { type?: unknown; created_at?: unknown; data?: { email_id?: unknown } } | null;
  const arrival = typeof e?.type === "string" && Object.hasOwn(ARRIVAL, e.type) ? ARRIVAL[e.type] : undefined;
  const id = e?.data?.email_id;
  if (!arrival || typeof id !== "string" || !id || id.length > 100) return null;
  const when = new Date(typeof e?.created_at === "string" ? e.created_at : NaN);
  const lower = RANK.slice(0, RANK.indexOf(arrival));
  const rows = await db
    .update(accountDeliveryLinks)
    .set({ arrival, arrivalAt: Number.isNaN(when.getTime()) ? new Date() : when })
    .where(and(eq(accountDeliveryLinks.providerId, id), or(isNull(accountDeliveryLinks.arrival), lower.length ? inArray(accountDeliveryLinks.arrival, [...lower]) : undefined)))
    .returning({ id: accountDeliveryLinks.id });
  if (!rows.length) return null;
  return arrival === "bounced" || arrival === "complained" ? arrival : "noted";
}
