"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { partners, partnerTicketCategories, supportServers } from "@/lib/db/schema";
import { runComparison } from "@/lib/delivery/compare";
import { deliveryOn, deliverySetupVisible, setDeliverySwitch, type DeliverySwitch } from "@/lib/delivery/config";
import { confirmationCandidates, confirmStudent, revokeConfirmation, type Candidates } from "@/lib/delivery/confirm";
import { revokeSend } from "@/lib/delivery/distributions";
import { liveReader } from "@/lib/delivery/reader";
import type { ActionResult } from "./orders";

/** The owner's side of ticket delivery. Every action checks the admin first, then its switch. */
const OFF = { ok: false as const, error: "This isn't switched on." };
const done = (): ActionResult => {
  revalidatePath("/admin/support/delivery");
  return { ok: true };
};

export async function switchDelivery(key: DeliverySwitch, enabled: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!deliverySetupVisible()) return OFF;
  const r = await setDeliverySwitch(db, key, enabled === true, admin.id);
  if (!r.ok) return r;
  await audit({ actorUserId: admin.id, action: enabled === true ? "delivery.switched_on" : "delivery.switched_off", entityType: "delivery_switch", entityId: key });
  return done();
}

/** Which partner's tickets live in a category. Empty: nobody's, so no ticket in it can be used. */
export async function assignTicketCategory(serverId: string, categoryId: string, partnerId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!deliverySetupVisible()) return OFF;
  const [server] = await db.select().from(supportServers).where(eq(supportServers.id, String(serverId)));
  if (!server?.ticketCategoryIds.includes(categoryId)) return { ok: false, error: "That isn't one of the ticket categories in the support settings." };
  if (!partnerId) await db.delete(partnerTicketCategories).where(eq(partnerTicketCategories.categoryId, categoryId));
  else {
    const [partner] = await db.select({ id: partners.id }).from(partners).where(eq(partners.id, String(partnerId)));
    if (!partner) return { ok: false, error: "That partner isn't here any more." };
    const set = { serverId: server.id, partnerId: partner.id, assignedByUserId: admin.id };
    await db.insert(partnerTicketCategories).values({ categoryId, ...set }).onConflictDoUpdate({ target: partnerTicketCategories.categoryId, set });
  }
  await audit({ actorUserId: admin.id, action: "delivery.category_assigned", entityType: "ticket_category", entityId: categoryId, metadata: { partnerId: partnerId || null } });
  return done();
}

export async function compareTicketsNow(): Promise<{ ok: true; counts: Record<string, number>; errors: string[] } | { ok: false; error: string }> {
  await requireAdmin();
  if (!(await deliveryOn(db, "comparison"))) return OFF;
  const r = await runComparison(db, liveReader, { trigger: "owner" });
  revalidatePath("/admin/support/delivery");
  return { ok: true, counts: r.counts, errors: r.errors };
}

export async function openUnclearTicket(serverId: string, channelId: string): Promise<Candidates> {
  await requireAdmin();
  if (!(await deliveryOn(db, "comparison"))) return OFF;
  return confirmationCandidates(db, liveReader, String(serverId), String(channelId));
}

export async function confirmTicketStudent(input: { serverId: string; channelId: string; discordUserId: string; evidenceHash: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!(await deliveryOn(db, "comparison"))) return OFF;
  const r = await confirmStudent(db, liveReader, {
    serverId: String(input.serverId),
    channelId: String(input.channelId),
    discordUserId: String(input.discordUserId),
    evidenceHash: String(input.evidenceHash),
    actorUserId: admin.id,
  });
  if (!r.ok) return r;
  await audit({ actorUserId: admin.id, action: "delivery.student_confirmed", entityType: "ticket_confirmation", entityId: r.id });
  return done();
}

/** Works while any switch is allowed, so a wrong confirmation can always be taken back. */
export async function takeBackConfirmation(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!deliverySetupVisible()) return OFF;
  const r = await revokeConfirmation(db, String(id), admin.id);
  if (!r.ok) return r;
  await audit({ actorUserId: admin.id, action: "delivery.confirmation_taken_back", entityType: "ticket_confirmation", entityId: String(id), metadata: { stoppedSends: r.stopped } });
  return done();
}

export async function stopSend(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!deliverySetupVisible()) return OFF;
  const r = await revokeSend(db, String(id), { adminUserId: admin.id });
  if (!r.ok) return r;
  await audit({ actorUserId: admin.id, action: "delivery.send_stopped", entityType: "unit_distribution", entityId: String(id) });
  return done();
}
