"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requestSignInCode, verifySignInCode } from "@/lib/portal/codes";
import { emailCodesAvailable } from "@/lib/portal/config";
import { deviceLabel } from "@/lib/portal/device";
import { sendPortalCode } from "@/lib/portal/email";
import { clearPortalCookie, currentPortalMember, setPortalCookie } from "@/lib/portal/gate";
import { portalCan } from "@/lib/portal/permissions";
import { revokeOwnSession } from "@/lib/portal/sessions";
import { openUnitDetails, type UnitDetailsResult } from "@/lib/portal/unit-access";
import { updateOwnUnit } from "@/lib/portal/units";
import { placePortalOrder, portalQuote, type Quote } from "@/lib/portal/checkout";
import { liveDeps } from "@/lib/wholesale/live";
import { revalidatePath } from "next/cache";

/**
 * Partner portal actions. Each one refuses when the portal is off. Codes are
 * posted in the form body only (never a URL), so nothing sensitive lands in
 * browser history, logs or the affiliate ?code= handling.
 */

export type SignInState =
  | { step: "email"; error?: string }
  | { step: "code"; email: string; message: string; error?: string };

export async function portalSignInStep(_prev: SignInState, formData: FormData): Promise<SignInState> {
  if (!emailCodesAvailable()) return { step: "email", error: "Email sign-in is not available yet." };
  const intent = String(formData.get("intent") ?? "");
  const email = String(formData.get("email") ?? "");

  if (intent === "send") {
    const r = await requestSignInCode(db, email, { send: sendPortalCode });
    if (!r.ok) return { step: "email", error: r.error };
    return { step: "code", email: email.trim().toLowerCase(), message: r.message };
  }

  if (intent === "verify") {
    const ua = (await headers()).get("user-agent");
    const r = await verifySignInCode(db, {
      email,
      code: formData.get("code"),
      trusted: formData.get("trusted") === "on",
      deviceLabel: deviceLabel(ua),
    });
    if (!r.ok) {
      return { step: "code", email: email.trim().toLowerCase(), message: "", error: r.error };
    }
    await setPortalCookie(r.token, r.expiresAt, r.trusted);
    redirect("/partner-portal");
  }

  return { step: "email" };
}

export async function portalSignOut(): Promise<void> {
  const viewer = await currentPortalMember();
  if (viewer) await revokeOwnSession(db, viewer, viewer.sessionId, "signed_out");
  await clearPortalCookie();
  redirect("/partner-portal/sign-in");
}

export type PortalActionResult = { ok: true } | { ok: false; error: string };

/** Sign out one of your own other devices. */
export async function portalRevokeDevice(sessionId: string): Promise<PortalActionResult> {
  const viewer = await currentPortalMember();
  if (!viewer) return { ok: false, error: "Please sign in again." };
  if (!portalCan(viewer, "manage_own_devices")) return { ok: false, error: "Not allowed." };
  if (sessionId === viewer.sessionId) return { ok: false, error: "Use Sign out for this device." };
  const done = await revokeOwnSession(db, viewer, String(sessionId), "revoked_by_member");
  return done ? { ok: true } : { ok: false, error: "That device is already signed out." };
}

/** Save your organization's student reference, notes or distribution date for one unit. */
export async function portalUpdateUnit(input: {
  slotId: string;
  studentRef?: string;
  notes?: string;
  distributedOn?: string;
}): Promise<PortalActionResult> {
  const viewer = await currentPortalMember();
  if (!viewer) return { ok: false, error: "Please sign in again." };
  const r = await updateOwnUnit(db, viewer, input);
  if (!r.ok) return r;
  revalidatePath("/partner-portal");
  return { ok: true };
}

/** One handed-over unit's sign-in details. Checked again from the session and the database on every call. */
export async function portalOpenUnit(slotId: string): Promise<UnitDetailsResult> {
  const viewer = await currentPortalMember();
  if (!viewer) return { ok: false, error: "Please sign in again." };
  return openUnitDetails(db, viewer, slotId);
}

/** Price and availability for a quantity, from the organization's approved prices. */
export async function portalQuoteAction(productId: string, quantity: number): Promise<{ ok: true; quote: Quote } | { ok: false; error: string }> {
  const viewer = await currentPortalMember();
  if (!viewer) return { ok: false, error: "Please sign in again." };
  return portalQuote(db, viewer, String(productId), quantity);
}

/** Place a reviewed order and go to its payment page. */
export async function portalPlaceOrder(input: {
  productId: string;
  quantity: number;
  expectedTotalCents: number;
  requestKey: string;
  acknowledged: boolean;
}): Promise<{ ok: true; payPath: string } | { ok: false; error: string }> {
  const viewer = await currentPortalMember();
  if (!viewer) return { ok: false, error: "Please sign in again." };
  const r = await placePortalOrder(db, viewer, input, liveDeps());
  if (!r.ok) return r;
  revalidatePath("/partner-portal");
  return { ok: true, payPath: r.payPath };
}
