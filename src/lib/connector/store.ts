import { and, desc, eq, gt, inArray, lt, notExists, sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { auditLogs, connectorApps, connectorCodes, connectorGrants, connectorPreviews, connectorSettings, sessions, users } from "@/lib/db/schema";
import { connectorOwners } from "@/lib/env";
import type { Db } from "@/lib/purchasing/store";
import {
  ACCESS_MS,
  CODE_MS,
  PER_MINUTE,
  REFRESH_MS,
  GROUPS,
  documentOk,
  hash,
  isChallenge,
  isDocumentId,
  isGroup,
  isSecret,
  newSecret,
  pkceOk,
  redirectOk,
  resourceOk,
  scopesOf,
  type Group,
} from "./rules";

/** Who may use the owner's assistant connection. Tokens and codes are kept as hashes only. */
export type App = { clientId: string; name: string; redirectUris: string[] };
export type Params = { responseType: string; clientId: string; redirectUri: string; challenge: string; method: string; state: string; resource: string };
export const PARAMS = {
  responseType: "response_type",
  clientId: "client_id",
  redirectUri: "redirect_uri",
  challenge: "code_challenge",
  method: "code_challenge_method",
  state: "state",
  resource: "resource",
} as const;

// ---------------------------------------------------------------- audit

/**
 * One row in the shop's audit trail, written inside the change it records, so
 * neither can exist without the other. `via` marks the connection. Metadata
 * never holds a token, a code or a note.
 */
export async function connectorAudit(
  tx: Db,
  e: { userId: string | null; action: string; entityType: string; entityId: string | null; metadata: Record<string, string | number | boolean | null> },
) {
  await tx.insert(auditLogs).values({ actorUserId: e.userId, action: e.action, entityType: e.entityType, entityId: e.entityId, metadata: { ...e.metadata, via: "connector" } });
}

export async function recentChanges(db: Database, limit = 30) {
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, metadata: auditLogs.metadata, at: auditLogs.createdAt, who: users.email })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(sql`${auditLogs.metadata}->>'via' = 'connector'`)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit);
  return rows.map((r) => {
    const m = (r.metadata ?? {}) as { what?: unknown; app?: unknown };
    return { id: r.id, at: r.at, who: r.who ?? "The shop", what: typeof m.what === "string" ? m.what : r.action, app: typeof m.app === "string" ? m.app : null };
  });
}

// ---------------------------------------------------------------- who and whether

/**
 * The shop has one admin role and it is shared, so the role alone does not
 * make someone the owner. The owner is an admin whose sign-in email is listed
 * in CONNECTOR_OWNER_EMAILS. With nothing listed, nobody is.
 */
export const isOwner = (u: { role: string; email: string } | null | undefined) => !!u && u.role === "admin" && connectorOwners.includes(u.email.trim().toLowerCase());

/** `lock` holds the answer still until the transaction ends, so switching off waits for a save in progress and nothing is saved after it. */
export async function switchedOn(db: Db, lock = false): Promise<boolean> {
  const q = db.select({ enabled: connectorSettings.enabled }).from(connectorSettings).where(eq(connectorSettings.id, "main"));
  const [s] = await (lock ? q.for("share") : q);
  return s?.enabled === true;
}

/** Still the owner, and still signed in on at least one device. Signing out everywhere ends the connection. */
export async function ownerStands(db: Db, userId: string, now: Date, lock = false): Promise<boolean> {
  const q = db.select({ role: users.role, email: users.email }).from(users).where(eq(users.id, userId));
  const [u] = await (lock ? q.for("share") : q);
  if (!isOwner(u)) return false;
  const [s] = await db.select({ x: sql`1` }).from(sessions).where(and(eq(sessions.userId, userId), gt(sessions.expires, now))).limit(1);
  return !!s;
}

/** Off also disconnects every app, so turning it on again never revives an old token. */
export async function setSwitch(db: Database, userId: string, on: boolean, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ role: users.role, email: users.email }).from(users).where(eq(users.id, userId));
    if (!isOwner(u)) return false;
    const set = { enabled: on, updatedBy: userId, updatedAt: now };
    await tx.insert(connectorSettings).values({ id: "main", ...set }).onConflictDoUpdate({ target: connectorSettings.id, set });
    let ended = 0;
    if (!on) {
      await tx.delete(connectorCodes);
      ended = (await tx.delete(connectorGrants).returning({ id: connectorGrants.id })).length;
    }
    await connectorAudit(tx, {
      userId,
      action: on ? "connector.enabled" : "connector.disabled",
      entityType: "connector",
      entityId: "main",
      metadata: { what: on ? "Turned the connection on" : `Turned the connection off and disconnected ${ended} ${ended === 1 ? "app" : "apps"}` },
    });
    return true;
  });
}

/** Someone who lost the role or signed out everywhere has to connect again, even if they come back. */
async function endFor(tx: Db, userId: string) {
  await tx.delete(connectorCodes).where(eq(connectorCodes.userId, userId));
  const gone = await tx.delete(connectorGrants).where(eq(connectorGrants.userId, userId)).returning({ id: connectorGrants.id });
  if (gone.length) {
    await connectorAudit(tx, {
      userId: null,
      action: "connector.stopped",
      entityType: "connector",
      entityId: "main",
      metadata: { what: "Disconnected every app: the owner account is signed out or no longer allowed" },
    });
  }
}

// ---------------------------------------------------------------- apps

const nameOf = (s: unknown, or: string) => {
  const name = typeof s === "string" ? s.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 60) : "";
  return name || or;
};
const urisOf = (s: unknown) => (Array.isArray(s) ? s.filter((u): u is string => typeof u === "string" && u.length < 1000 && redirectOk(u)) : []);
const MAX_APPS = 200;

/** Registering gives nothing by itself. The owner still has to say yes while signed in. */
export async function registerApp(db: Database, input: Record<string, unknown>, now: Date): Promise<App | "invalid" | "busy" | "off"> {
  if (!(await switchedOn(db))) return "off";
  const redirectUris = urisOf(input.redirect_uris);
  if (!redirectUris.length || redirectUris.length > 5 || redirectUris.length !== (input.redirect_uris as unknown[]).length) return "invalid";
  // Apps nobody approved within a day are cleared, or within an hour when strangers have filled the table.
  const clear = (ms: number) =>
    db.delete(connectorApps).where(
      and(lt(connectorApps.createdAt, new Date(now.getTime() - ms)), notExists(db.select({ x: sql`1` }).from(connectorGrants).where(eq(connectorGrants.appId, connectorApps.clientId)))),
    );
  const count = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(connectorApps))[0].n;
  await clear(86_400_000);
  if ((await count()) >= MAX_APPS) {
    await clear(3600_000);
    if ((await count()) >= MAX_APPS) return "busy";
  }
  const app = { clientId: newSecret("accshopp_app"), name: nameOf(input.client_name, "An app"), redirectUris };
  await db.insert(connectorApps).values({ ...app, createdAt: now });
  return app;
}

export type Fetcher = (url: string) => Promise<unknown>;
const fetchDocument: Fetcher = async (url) => {
  const r = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
  const text = r.ok ? await r.text() : "";
  return text && text.length < 64_000 ? JSON.parse(text) : null;
};

export async function findApp(db: Database, clientId: string, read: Fetcher = fetchDocument): Promise<App | null> {
  if (!isDocumentId(clientId)) {
    if (!isSecret("accshopp_app", clientId)) return null;
    const [a] = await db.select().from(connectorApps).where(eq(connectorApps.clientId, clientId));
    return a ? { clientId: a.clientId, name: a.name, redirectUris: a.redirectUris } : null;
  }
  if (!documentOk(clientId)) return null;
  try {
    const d = (await read(clientId)) as Record<string, unknown> | null;
    const redirectUris = urisOf(d?.redirect_uris);
    return d?.client_id === clientId && redirectUris.length ? { clientId, name: nameOf(d.client_name, new URL(clientId).hostname), redirectUris } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- approval

/** Checked when the page opens and again when the owner taps Connect. */
export async function checkRequest(db: Database, p: Params, resource: string, read?: Fetcher): Promise<{ app: App } | { problem: string }> {
  if (!(await switchedOn(db))) return { problem: "The connection is switched off. Turn it on first, then connect again from ChatGPT." };
  const app = await findApp(db, p.clientId, read);
  if (!app) return { problem: "ACCSHOPP does not know this app. Remove it in ChatGPT and add it again." };
  if (!redirectOk(p.redirectUri) || !app.redirectUris.includes(p.redirectUri)) return { problem: "This request does not come from ChatGPT." };
  if (p.responseType !== "code" || p.method !== "S256" || !isChallenge(p.challenge) || !resourceOk(p.resource, resource)) return { problem: "The app sent an incomplete request. Start again from ChatGPT." };
  return { app };
}

/** Null when this person may not approve, or the switch went off meanwhile. */
export async function createCode(db: Database, userId: string, app: App, p: Params, write: boolean, resource: string, now: Date): Promise<string | null> {
  const code = newSecret("accshopp_code");
  return db.transaction(async (tx) => {
    if (!(await switchedOn(tx, true)) || !(await ownerStands(tx, userId, now, true))) return null;
    await tx.delete(connectorCodes).where(lt(connectorCodes.expiresAt, now));
    await tx.insert(connectorCodes).values({
      codeHash: hash(code),
      userId,
      appId: app.clientId,
      appName: app.name,
      redirectUri: p.redirectUri,
      challenge: p.challenge,
      resource,
      write,
      expiresAt: new Date(now.getTime() + CODE_MS),
    });
    await connectorAudit(tx, {
      userId,
      action: "connector.approved",
      entityType: "connector",
      entityId: "main",
      metadata: { app: app.name, write, what: `Approved ${app.name}: ${write ? "reads and confirmed entries" : "reads only"}` },
    });
    return code;
  });
}

// ---------------------------------------------------------------- tokens

type Tokens = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };
const fresh = (now: Date) => {
  const [access, refresh] = [newSecret("accshopp_at"), newSecret("accshopp_rt")];
  return {
    access,
    refresh,
    row: { accessHash: hash(access), accessExpiresAt: new Date(now.getTime() + ACCESS_MS), refreshHash: hash(refresh), refreshExpiresAt: new Date(now.getTime() + REFRESH_MS) },
  };
};
const reply = (t: ReturnType<typeof fresh>, write: boolean): Tokens => ({ access_token: t.access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: t.refresh, scope: scopesOf(write) });

/** The delete is the claim, so a code works once even when two requests arrive together. A failed try uses it up. */
export async function redeemCode(db: Database, input: { code: unknown; clientId: string; redirectUri: string; verifier: string; resource: string }, now: Date): Promise<Tokens | null> {
  const { code } = input;
  if (!isSecret("accshopp_code", code)) return null;
  return db.transaction(async (tx) => {
    if (!(await switchedOn(tx, true))) return null;
    const [c] = await tx.delete(connectorCodes).where(eq(connectorCodes.codeHash, hash(code))).returning();
    if (!c || c.expiresAt <= now || c.appId !== input.clientId || c.redirectUri !== input.redirectUri || c.resource !== input.resource || !pkceOk(input.verifier, c.challenge)) return null;
    if (!(await ownerStands(tx, c.userId, now, true))) return null;
    const t = fresh(now);
    await tx.insert(connectorGrants).values({ userId: c.userId, appId: c.appId, appName: c.appName, resource: c.resource, write: c.write, createdAt: now, ...t.row });
    return reply(t, c.write);
  });
}

/** Each refresh retires the pair before it, and never adds rights. */
export async function refreshGrant(db: Database, input: { token: unknown; clientId: string; resource: string }, now: Date): Promise<Tokens | null> {
  const { token } = input;
  if (!isSecret("accshopp_rt", token)) return null;
  const t = fresh(now);
  return db.transaction(async (tx) => {
    if (!(await switchedOn(tx, true))) return null;
    const [g] = await tx
      .update(connectorGrants)
      .set(t.row)
      .where(
        and(
          eq(connectorGrants.refreshHash, hash(token)),
          eq(connectorGrants.appId, input.clientId),
          eq(connectorGrants.resource, input.resource),
          gt(connectorGrants.refreshExpiresAt, now),
        ),
      )
      .returning({ userId: connectorGrants.userId, write: connectorGrants.write });
    if (!g) return null;
    if (await ownerStands(tx, g.userId, now)) return reply(t, g.write);
    await endFor(tx, g.userId);
    return null;
  });
}

export async function revokeToken(db: Database, token: unknown) {
  const column = isSecret("accshopp_at", token) ? connectorGrants.accessHash : isSecret("accshopp_rt", token) ? connectorGrants.refreshHash : null;
  if (!column) return;
  await db.transaction(async (tx) => {
    const [g] = await tx.delete(connectorGrants).where(eq(column, hash(token as string))).returning({ id: connectorGrants.id, userId: connectorGrants.userId, app: connectorGrants.appName });
    if (g) await connectorAudit(tx, { userId: g.userId, action: "connector.disconnected", entityType: "connector", entityId: g.id, metadata: { app: g.app, what: `${g.app} disconnected itself` } });
  });
}

export type Grant = { id: string; userId: string; app: string; write: boolean; groups: Group[] };
/** Finds who is calling, counts the call and checks everything again: the switch, the server, the owner. */
export async function useGrant(db: Database, token: string, resource: string, now: Date): Promise<Grant | "too_many" | null> {
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const [g] = await db
    .update(connectorGrants)
    .set({ lastUsedAt: now, minute, calls: sql`case when ${connectorGrants.minute} = ${minute.toISOString()}::timestamptz then ${connectorGrants.calls} + 1 else 1 end` })
    .where(and(eq(connectorGrants.accessHash, hash(token)), eq(connectorGrants.resource, resource), gt(connectorGrants.accessExpiresAt, now)))
    .returning();
  if (!g || !(await switchedOn(db))) return null;
  if (!(await ownerStands(db, g.userId, now))) {
    await db.transaction((tx) => endFor(tx, g.userId));
    return null;
  }
  return g.calls > PER_MINUTE ? "too_many" : { id: g.id, userId: g.userId, app: g.appName, write: g.write, groups: g.groups.filter(isGroup) };
}

export const listGrants = (db: Database, now: Date) =>
  db
    .select({ id: connectorGrants.id, appName: connectorGrants.appName, write: connectorGrants.write, groups: connectorGrants.groups, createdAt: connectorGrants.createdAt, lastUsedAt: connectorGrants.lastUsedAt })
    .from(connectorGrants)
    .where(gt(connectorGrants.refreshExpiresAt, now))
    .orderBy(desc(connectorGrants.createdAt));

export async function removeGrant(db: Database, userId: string, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [g] = await tx.delete(connectorGrants).where(eq(connectorGrants.id, id)).returning({ app: connectorGrants.appName });
    if (g) await connectorAudit(tx, { userId, action: "connector.disconnected", entityType: "connector", entityId: id, metadata: { app: g.app, what: `Disconnected ${g.app}` } });
  });
}

/**
 * Switches one group on or off for one connected app. The lock waits for a
 * save in progress, and switching off drops every preview not confirmed yet,
 * so nothing prepared before can be saved after, even once it is on again.
 */
export async function setGroup(db: Database, userId: string, grantId: string, group: Group, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ role: users.role, email: users.email }).from(users).where(eq(users.id, userId));
    if (!isOwner(u)) return false;
    const [g] = await tx.select({ id: connectorGrants.id, app: connectorGrants.appName, groups: connectorGrants.groups }).from(connectorGrants).where(eq(connectorGrants.id, grantId)).for("update");
    if (!g) return false;
    if (g.groups.includes(group) === on) return true;
    await tx.update(connectorGrants).set({ groups: on ? [...g.groups, group] : g.groups.filter((x) => x !== group) }).where(eq(connectorGrants.id, grantId));
    if (!on) await tx.delete(connectorPreviews).where(and(eq(connectorPreviews.grantId, grantId), sql`${connectorPreviews.confirmedAt} is null`));
    await connectorAudit(tx, {
      userId,
      action: on ? "connector.group_enabled" : "connector.group_disabled",
      entityType: "connector",
      entityId: grantId,
      metadata: { app: g.app, group, what: `${on ? "Switched on" : "Switched off"} for ${g.app}: ${GROUPS[group].label}` },
    });
    return true;
  });
}

/** Previews nobody confirmed are dropped after a day. Confirmed ones stay: they hold the receipt. */
export async function clearOldPreviews(db: Db, now: Date) {
  const old = db
    .select({ id: connectorPreviews.id })
    .from(connectorPreviews)
    .where(and(lt(connectorPreviews.expiresAt, new Date(now.getTime() - 86_400_000)), sql`${connectorPreviews.confirmedAt} is null`));
  await db.delete(connectorPreviews).where(inArray(connectorPreviews.id, old));
}
