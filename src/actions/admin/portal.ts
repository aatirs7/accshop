"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { portalOn } from "@/lib/portal/config";
import { recordVerifiedHandover } from "@/lib/portal/handover";
import { fulfilledDateToInstant } from "@/lib/orders/status";
import {
  addPartnerMember,
  removePartnerMember,
  revokeMemberSessions,
  setPartnerPortal,
  setPartnerBrand,
  type MemberResult,
  type PlainResult,
} from "@/lib/portal/members";

/**
 * Owner controls for partner portal membership and look. Admin only. They work
 * while the main portal switch is off, so an organization can be prepared
 * first; no member can sign in until the switch is on. Nothing here sends an
 * email or an invitation: the owner tells the member themselves.
 */

/** Opening a partner's portal is the one step that waits for the main switch. Closing never does. */
const OFF = { ok: false as const, error: "The main portal switch is off, so a partner's portal can't be opened yet." };

export async function addPartnerMemberAction(formData: FormData): Promise<MemberResult> {
  const admin = await requireAdmin();
  const partnerId = String(formData.get("partnerId") ?? "");
  const r = await addPartnerMember(db, {
    partnerId,
    email: formData.get("email"),
    displayName: formData.get("displayName"),
    confirmed: formData.get("confirmed") === "on",
    actorUserId: admin.id,
  });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.member_added", entityType: "partner", entityId: partnerId, metadata: { memberId: r.memberId } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function removePartnerMemberAction(partnerId: string, memberId: string): Promise<PlainResult> {
  const admin = await requireAdmin();
  const r = await removePartnerMember(db, { memberId, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.member_removed", entityType: "partner", entityId: partnerId, metadata: { memberId } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function revokeMemberSessionsAction(partnerId: string, memberId: string): Promise<PlainResult> {
  const admin = await requireAdmin();
  const r = await revokeMemberSessions(db, { memberId, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.member_signed_out", entityType: "partner", entityId: partnerId, metadata: { memberId } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function setPartnerPortalAction(partnerId: string, open: boolean): Promise<PlainResult> {
  const admin = await requireAdmin();
  if (open && !portalOn()) return OFF;
  const r = await setPartnerPortal(db, { partnerId, open, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: open ? "partner.portal_opened" : "partner.portal_closed", entityType: "partner", entityId: partnerId });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function setPartnerBrandAction(partnerId: string, displayName: string, accent: string): Promise<PlainResult> {
  const admin = await requireAdmin();
  const r = await setPartnerBrand(db, { partnerId, displayName, accent, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.portal_brand_set", entityType: "partner", entityId: partnerId, metadata: { accent } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

/** One action: assign verified stock (if needed) and record the handover day. Starts the unit's warranty. */
export async function recordHandoverAction(input: { partnerId: string; slotId: string; stockAccountId?: string; day: string; requestKey?: string }): Promise<PlainResult> {
  const admin = await requireAdmin();
  const at = fulfilledDateToInstant(String(input.day ?? ""));
  if (!at) return { ok: false, error: "Pick a valid handover date that isn't in the future." };
  const key = typeof input.requestKey === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(input.requestKey) ? input.requestKey : null;
  const r = await recordVerifiedHandover(db, {
    partnerId: String(input.partnerId),
    slotId: String(input.slotId),
    stockAccountId: input.stockAccountId ? String(input.stockAccountId) : null,
    at,
    actorUserId: admin.id,
    requestKey: key,
  });
  if (!r.ok) return r;
  if (!r.already) {
    await audit({ actorUserId: admin.id, action: "partner.unit_handed_over", entityType: "account_slot", entityId: String(input.slotId), metadata: { day: input.day } });
  }
  revalidatePath("/admin", "layout");
  return { ok: true };
}
