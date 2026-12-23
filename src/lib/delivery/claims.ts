import { and, eq, gt } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { accountSlots, partners, supportServers, unitClaimSessions, unitDistributions } from "@/lib/db/schema";
import { brandFor } from "@/lib/portal/brand";
import { hashToken } from "@/lib/portal/sessions";
import { openUnitForStudent, type StudentOpenResult, type UnitDetail } from "@/lib/portal/unit-access";
import { DiscordError } from "@/lib/support/discord";
import { CLAIM_SESSION_MS } from "./config";
import type { ClaimState } from "./claim-text";
import type { DiscordIdentity } from "./identity";
import { isClaimToken, newToken } from "./notice";
import type { TicketReader } from "./reader";
import { effectiveState } from "./state";

/**
 * The student's side. The link says which send; Discord says who is asking.
 * Neither is enough alone, and opening the link changes nothing.
 */

async function sendByToken(db: Database, token: unknown) {
  if (!isClaimToken(token)) return null;
  const [row] = await db
    .select({ d: unitDistributions, guildId: supportServers.guildId, businessName: partners.businessName, brand: partners.portalBrand })
    .from(unitDistributions)
    .innerJoin(supportServers, eq(supportServers.id, unitDistributions.serverId))
    .innerJoin(partners, eq(partners.id, unitDistributions.partnerId))
    .where(eq(unitDistributions.noticeTokenHash, hashToken(token)));
  return row ?? null;
}

async function sessionFor(db: Database, distributionId: string, sessionToken: string | undefined, now: Date) {
  if (!isClaimToken(sessionToken)) return null;
  const [s] = await db
    .select({ discordUserId: unitClaimSessions.discordUserId, discordName: unitClaimSessions.discordName })
    .from(unitClaimSessions)
    .where(and(eq(unitClaimSessions.tokenHash, hashToken(sessionToken)), eq(unitClaimSessions.distributionId, distributionId), gt(unitClaimSessions.expiresAt, now)));
  return s ?? null;
}

/** Still in the server: a person who left or was removed can't open it until they are back. */
async function inServer(reader: TicketReader, guildId: string, discordId: string): Promise<"yes" | "left" | "busy"> {
  try {
    await reader.guildMember(guildId, discordId);
    return "yes";
  } catch (e) {
    return e instanceof DiscordError && e.status === 404 ? "left" : "busy";
  }
}

export type ClaimView = { state: ClaimState; partnerName: string | null; until: Date | null };

/**
 * What the page says. To anyone not signed in, or signed in as someone else,
 * it gives no name, no ticket and no hint of what is inside.
 */
export async function claimView(db: Database, reader: TicketReader, token: unknown, sessionToken: string | undefined, now = new Date()): Promise<ClaimView> {
  const row = await sendByToken(db, token);
  if (!row) return { state: "invalid", partnerName: null, until: null };
  const { d } = row;
  const partnerName = brandFor(row.brand, row.businessName).displayName;
  const say = (state: ClaimState, until: Date | null = null): ClaimView => ({ state, partnerName, until });
  const who = await sessionFor(db, d.id, sessionToken, now);
  if (who && who.discordUserId !== d.recipientDiscordId) return say("wrong");
  const state = effectiveState(d, now);
  if (state === "expired") return say("expired");
  if (state !== "claimed" && state !== "notified" && state !== "notifying") return say("ended");
  if (!who) return say("signin");
  if (state === "claimed" && d.accessEndsAt!.getTime() <= now.getTime()) return say("closed", d.accessEndsAt);
  const [slot] = await db.select({ id: accountSlots.id }).from(accountSlots).where(eq(accountSlots.replacesSlotId, d.slotId));
  if (slot) return say("unavailable");
  if ((await inServer(reader, row.guildId, who.discordUserId)) === "left") return say("left");
  return state === "claimed" ? say("claimed", d.accessEndsAt) : say("ready", d.expiresAt);
}

/** After Discord vouched for someone: a short sign-in for this one send. Who they are is compared when they ask. */
export async function startClaimSession(db: Database, token: unknown, who: DiscordIdentity, now = new Date()): Promise<{ sessionToken: string; expiresAt: Date } | null> {
  const row = await sendByToken(db, token);
  if (!row) return null;
  const sessionToken = newToken();
  const expiresAt = new Date(now.getTime() + CLAIM_SESSION_MS);
  await db.insert(unitClaimSessions).values({ distributionId: row.d.id, tokenHash: hashToken(sessionToken), discordUserId: who.id, discordName: who.name, createdAt: now, expiresAt });
  return { sessionToken, expiresAt };
}

export type OpenResult =
  | { ok: true; first: boolean; fields: UnitDetail[]; steps: string[]; accessEndsAt: string }
  | { ok: false; state: ClaimState };

/** "Show my details". Everything is checked again; the server lookup comes first, so no row waits on Discord. */
export async function openClaim(db: Database, reader: TicketReader, token: unknown, sessionToken: string | undefined, now: () => Date = () => new Date()): Promise<OpenResult> {
  const row = await sendByToken(db, token);
  if (!row) return { ok: false, state: "invalid" };
  const who = await sessionFor(db, row.d.id, sessionToken, now());
  if (!who) return { ok: false, state: "signin" };
  if (who.discordUserId !== row.d.recipientDiscordId) return { ok: false, state: "wrong" };
  const there = await inServer(reader, row.guildId, who.discordUserId);
  if (there !== "yes") return { ok: false, state: there };
  const r: StudentOpenResult = await openUnitForStudent(db, { noticeTokenHash: row.d.noticeTokenHash, sessionTokenHash: hashToken(sessionToken!) }, now());
  if (!r.ok) return { ok: false, state: r.reason };
  return { ...r, accessEndsAt: r.accessEndsAt.toISOString() };
}
