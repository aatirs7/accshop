"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { portalOn } from "@/lib/portal/config";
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
 * Owner controls for partner portal membership. Admin only, and refused while
 * the portal switch is off. Nothing here sends an email or an invitation: the
 * owner tells the member themselves once the pilot is accepted.
 */

const OFF = { ok: false as const, error: "The partner portal is switched off." };

export async function addPartnerMemberAction(formData: FormData): Promise<MemberResult> {
  const admin = await requireAdmin();
  if (!portalOn()) return OFF;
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
  if (!portalOn()) return OFF;
  const r = await removePartnerMember(db, { memberId, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.member_removed", entityType: "partner", entityId: partnerId, metadata: { memberId } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function revokeMemberSessionsAction(partnerId: string, memberId: string): Promise<PlainResult> {
  const admin = await requireAdmin();
  if (!portalOn()) return OFF;
  const r = await revokeMemberSessions(db, { memberId, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.member_signed_out", entityType: "partner", entityId: partnerId, metadata: { memberId } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function setPartnerPortalAction(partnerId: string, open: boolean): Promise<PlainResult> {
  const admin = await requireAdmin();
  if (!portalOn()) return OFF;
  const r = await setPartnerPortal(db, { partnerId, open, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: open ? "partner.portal_opened" : "partner.portal_closed", entityType: "partner", entityId: partnerId });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}

export async function setPartnerBrandAction(partnerId: string, displayName: string, accent: string): Promise<PlainResult> {
  const admin = await requireAdmin();
  if (!portalOn()) return OFF;
  const r = await setPartnerBrand(db, { partnerId, displayName, accent, actorUserId: admin.id });
  if (r.ok) {
    await audit({ actorUserId: admin.id, action: "partner.portal_brand_set", entityType: "partner", entityId: partnerId, metadata: { accent } });
    revalidatePath(`/admin/partners/${partnerId}`);
  }
  return r;
}
