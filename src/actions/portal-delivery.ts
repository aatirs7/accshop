"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { distributionOn } from "@/lib/delivery/config";
import { distributeUnit, listTickets, revokeSend, settleNotice, type SendInput, type SendOutcome, type TicketList } from "@/lib/delivery/distributions";
import { liveDelivery } from "@/lib/delivery/live";
import { currentPortalMember } from "@/lib/portal/gate";

/**
 * The partner's side of ticket delivery. Every action refuses unless all its
 * switches are on, and takes the organization from the session only.
 */
const SIGN_IN = { ok: false as const, error: "Please sign in again." };
const OFF = { ok: false as const, error: "This isn't switched on." };

async function member() {
  if (!(await distributionOn(db))) return OFF;
  const viewer = await currentPortalMember();
  return viewer ? { ok: true as const, viewer } : SIGN_IN;
}

export async function portalFindTickets(input: { slotId: string; q?: string; page?: number }): Promise<TicketList> {
  const m = await member();
  if (!m.ok) return m;
  return listTickets(db, liveDelivery(), m.viewer, { slotId: input?.slotId, q: input?.q, page: input?.page });
}

/** Confirm and notify: one press, one send, one message. */
export async function portalDistribute(input: SendInput): Promise<SendOutcome> {
  const m = await member();
  if (!m.ok) return m;
  const r = await distributeUnit(db, liveDelivery(), m.viewer, input ?? {});
  if (r.ok) revalidatePath("/partner-portal", "layout");
  return r;
}

export async function portalStopSend(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const m = await member();
  if (!m.ok) return m;
  const r = await revokeSend(db, String(id), { viewer: m.viewer });
  if (r.ok) revalidatePath("/partner-portal", "layout");
  return r;
}

/** Looks in the ticket for a notice whose fate is unknown. */
export async function portalCheckSend(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const m = await member();
  if (!m.ok) return m;
  const state = await settleNotice(db, liveDelivery(), String(id), m.viewer);
  if (!state) return { ok: false, error: "That send isn't here." };
  revalidatePath("/partner-portal", "layout");
  return state === "notifying" || state === "selected" ? { ok: false, error: "Not clear yet. Check again in two minutes." } : { ok: true };
}
