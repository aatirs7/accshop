import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { portalOn } from "./config";
import { resolvePortalSession, type PortalViewer } from "./sessions";

/**
 * The one place a portal request learns who it is for. The organization id
 * comes only from the session row, never from the browser, so every portal
 * query is scoped by `viewer.partnerId` from here.
 */

const secure = () => env.APP_URL.startsWith("https");
/** `__Host-` on HTTPS: the cookie is bound to this host, secure, path "/". */
export const portalCookieName = () => (secure() ? "__Host-acc_portal" : "acc_portal");

export async function readPortalToken(): Promise<string | undefined> {
  return (await cookies()).get(portalCookieName())?.value;
}

export async function setPortalCookie(token: string, expiresAt: Date, trusted: boolean): Promise<void> {
  (await cookies()).set(portalCookieName(), token, {
    httpOnly: true,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    // A device that is not trusted keeps the cookie only until the browser closes.
    ...(trusted ? { expires: expiresAt } : {}),
  });
}

export async function clearPortalCookie(): Promise<void> {
  // Overwrite rather than delete: a __Host- cookie is only cleared by a
  // header that is itself Secure with path "/".
  (await cookies()).set(portalCookieName(), "", { httpOnly: true, secure: secure(), sameSite: "lax", path: "/", maxAge: 0 });
}

/**
 * 404 when the portal is switched off, as if it did not exist. Waits for a
 * real request first, so the switch is read at request time and a build made
 * while it was off never bakes in a 404 (or a page) for later.
 */
export async function requirePortalOn(): Promise<void> {
  await connection();
  if (!portalOn()) notFound();
}

/** For portal pages: the signed-in member, or a redirect to sign-in. */
export async function requirePortalMember(): Promise<PortalViewer> {
  await requirePortalOn();
  const viewer = await resolvePortalSession(db, await readPortalToken());
  if (!viewer) redirect("/partner-portal/sign-in");
  return viewer;
}

/** For portal actions: the signed-in member, or null (the action refuses). */
export async function currentPortalMember(): Promise<PortalViewer | null> {
  if (!portalOn()) return null;
  return resolvePortalSession(db, await readPortalToken());
}
