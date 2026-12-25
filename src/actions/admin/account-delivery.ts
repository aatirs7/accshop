"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { deliveryEmailsOn, setOwnerSwitch } from "@/lib/account-delivery/config";
import { cancelDelivery, deliver, endLink, reissue, reserveUnits, resolveUnclear, sendAgain, tryAgain, type DeliverResult, type Mailer } from "@/lib/account-delivery/send";
import { sendTracked } from "@/lib/email/resend";
import type { ActionResult } from "./orders";

const OFF = { ok: false as const, error: "Account delivery emails are switched off, so nothing was sent." };
const mailer: Mailer = (m) => sendTracked({ kind: "account_delivery", ...m });
const id = z.string().trim().min(1).max(64);
const units = z.array(z.object({ deliverableId: id, stockAccountId: id })).min(1).max(50);

export type DeliveryActionResult = DeliverResult;

const refresh = () => revalidatePath("/admin", "layout");

async function record(actorUserId: string, action: string, r: DeliverResult, extra: Record<string, unknown> = {}) {
  if (r.ok) await audit({ actorUserId, action: `account_delivery.${action}`, entityType: "account_delivery", entityId: r.deliveryId, metadata: { state: r.state, email: r.linkState, ...extra } });
  refresh();
  return r;
}

/** Holds approved stock for the chosen accounts. Works while the emails are off, exactly like Assign does. */
export async function reserveForDelivery(orderId: string, picks: { deliverableId: string; stockAccountId: string }[]): Promise<ActionResult> {
  const admin = await requireAdmin();
  const o = id.safeParse(orderId);
  const p = units.safeParse(picks);
  if (!o.success || !p.success) return { ok: false, error: "Choose a stock account for every account you picked." };
  const r = await reserveUnits(db, { orderId: o.data, picks: p.data, actorUserId: admin.id });
  if (!r.ok) return r;
  for (const a of r.assigned) await audit({ actorUserId: admin.id, action: "stock_account.assigned", entityType: "stock_account", entityId: a.stockAccountId, metadata: { slotId: a.slotId } });
  refresh();
  return { ok: true };
}

export async function deliverAccounts(input: { orderId: string; units: { deliverableId: string; stockAccountId: string }[]; recipient: string; requestKey: string }): Promise<DeliverResult> {
  const admin = await requireAdmin();
  if (!(await deliveryEmailsOn(db))) return OFF;
  const p = z.object({ orderId: id, units, recipient: z.string().max(254), requestKey: z.string().trim().min(8).max(100) }).safeParse(input);
  if (!p.success) return { ok: false, error: "Review the delivery again." };
  return record(admin.id, "delivered", await deliver(db, mailer, { ...p.data, actorUserId: admin.id }), { accounts: p.data.units.length });
}

export async function retryDelivery(deliveryId: string): Promise<DeliverResult> {
  const admin = await requireAdmin();
  if (!(await deliveryEmailsOn(db))) return OFF;
  return record(admin.id, "tried_again", await tryAgain(db, mailer, String(deliveryId)));
}

export async function sendDeliveryAgain(deliveryId: string): Promise<DeliverResult> {
  const admin = await requireAdmin();
  if (!(await deliveryEmailsOn(db))) return OFF;
  return record(admin.id, "sent_again", await sendAgain(db, mailer, String(deliveryId), admin.id));
}

export async function answerUnclear(deliveryId: string, answer: "arrived" | "lost"): Promise<DeliverResult> {
  const admin = await requireAdmin();
  if (answer !== "arrived" && answer !== "lost") return { ok: false, error: "Pick one of the two answers." };
  return record(admin.id, answer === "arrived" ? "marked_arrived" : "marked_not_arrived", await resolveUnclear(db, String(deliveryId), answer));
}

export async function stopDelivery(deliveryId: string): Promise<DeliverResult> {
  const admin = await requireAdmin();
  return record(admin.id, "cancelled", await cancelDelivery(db, String(deliveryId)));
}

export async function endPrivateLink(deliveryId: string): Promise<DeliverResult> {
  const admin = await requireAdmin();
  return record(admin.id, "link_ended", await endLink(db, String(deliveryId)));
}

/** A new link for the same buyer. `checked` is the owner saying how they made sure it is the buyer who asks. */
export async function sendNewLink(deliveryId: string, recipient: string, checked: string): Promise<DeliverResult> {
  const admin = await requireAdmin();
  if (!(await deliveryEmailsOn(db))) return OFF;
  const how = String(checked ?? "").trim().slice(0, 200);
  if (how.length < 3) return { ok: false, error: "Write how you made sure this is the buyer." };
  return record(admin.id, "new_link", await reissue(db, mailer, { deliveryId: String(deliveryId), recipient: String(recipient), actorUserId: admin.id }), { checked: how });
}

export async function switchAccountDelivery(enabled: boolean): Promise<ActionResult> {
  const admin = await requireAdmin();
  const r = await setOwnerSwitch(db, enabled === true, admin.id);
  if (!r.ok) return r;
  await audit({ actorUserId: admin.id, action: enabled === true ? "account_delivery.switched_on" : "account_delivery.switched_off", entityType: "setting", entityId: "account_delivery" });
  refresh();
  return { ok: true };
}
