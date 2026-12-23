import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Database } from "@/lib/db";
import { deliverySwitches } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { portalOn } from "@/lib/portal/config";

/**
 * Ticket delivery switches, read on the server only. Like the portal, each has
 * two halves and needs both: an environment value that is exactly "on", and a
 * row in the database an admin switched on. No row, a typo, or a database that
 * cannot answer all mean off. The environment is read first, so with it off
 * nothing here ever touches the database.
 */
export type DeliverySwitch = "comparison" | "claims" | "distribution";

export const DELIVERY_SWITCHES: DeliverySwitch[] = ["comparison", "claims", "distribution"];

export function envSwitch(key: DeliverySwitch): boolean {
  const value = { comparison: env.TICKET_COMPARISON, claims: env.UNIT_CLAIMS, distribution: env.PARTNER_DISTRIBUTION }[key];
  return value === "on";
}

export async function deliveryOn(db: Database, key: DeliverySwitch): Promise<boolean> {
  if (!envSwitch(key)) return false;
  try {
    const [row] = await db.select({ enabled: deliverySwitches.enabled }).from(deliverySwitches).where(eq(deliverySwitches.key, key));
    return row?.enabled === true;
  } catch {
    return false;
  }
}

/** The partner's Distribute action. A send is useless without the page it leads to, so it needs the claims switch too. */
export async function distributionOn(db: Database): Promise<boolean> {
  return portalOn() && (await deliveryOn(db, "distribution")) && (await deliveryOn(db, "claims"));
}

/** Any switch at all allowed by the environment: the owner's setup page exists only then. */
export const deliverySetupVisible = () => DELIVERY_SWITCHES.some(envSwitch);

/** For pages: 404 while a switch is off, read at request time so a build never bakes the answer in. */
export async function requireDelivery(on: () => Promise<boolean> | boolean): Promise<void> {
  await connection();
  if (!(await on())) notFound();
}

export async function setDeliverySwitch(db: Database, key: DeliverySwitch, enabled: boolean, actorUserId: string, now = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!DELIVERY_SWITCHES.includes(key)) return { ok: false, error: "Unknown switch." };
  if (enabled && !envSwitch(key)) return { ok: false, error: "This is still closed on the server, so it can't be switched on here yet." };
  const set = { enabled, updatedByUserId: actorUserId, updatedAt: now };
  await db.insert(deliverySwitches).values({ key, ...set }).onConflictDoUpdate({ target: deliverySwitches.key, set });
  return { ok: true };
}

const HOUR = 60 * 60 * 1000;
/** How long the student has to open it the first time. */
export const CLAIM_WINDOW_MS = 72 * HOUR;
/** How long they can open it again after that. */
export const REACCESS_WINDOW_MS = 24 * HOUR;
/** Signed in with Discord on the claim page. */
export const CLAIM_SESSION_MS = 30 * 60 * 1000;
/** Openings of one send in an hour. */
export const CLAIM_OPENS_PER_HOUR = 20;
/** A notice not found in the ticket after this long was not sent. */
export const NOTICE_SETTLE_MS = 2 * 60 * 1000;
