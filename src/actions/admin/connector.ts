"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { checkRequest, createCode, isOwner, removeGrant, setGroup, setSwitch, type Params } from "@/lib/connector/store";
import { isGroup } from "@/lib/connector/rules";
import { backTo, urls } from "@/lib/connector/urls";
import type { ActionResult } from "./orders";

const OWNER_ONLY = { ok: false as const, error: "Only the owner account can do this." };

/** An admin whose email is listed as the owner's. The database is asked again where it matters. */
async function owner() {
  const admin = await requireAdmin();
  return isOwner({ role: admin.role, email: admin.email ?? "" }) ? admin : null;
}

export async function setConnectorSwitch(on: boolean): Promise<ActionResult> {
  const me = await owner();
  if (!me || !(await setSwitch(db, me.id, on === true, new Date()))) return OWNER_ONLY;
  revalidatePath("/admin/connector");
  return { ok: true };
}

export async function disconnectConnectorApp(id: string): Promise<ActionResult> {
  const me = await owner();
  if (!me) return OWNER_ONLY;
  await removeGrant(db, me.id, String(id));
  revalidatePath("/admin/connector");
  return { ok: true };
}

/** One group for one connected app. This is the only place a group can be switched on. */
export async function setConnectorGroup(id: string, group: string, on: boolean): Promise<ActionResult> {
  const me = await owner();
  if (!me) return OWNER_ONLY;
  if (!isGroup(group) || !(await setGroup(db, me.id, String(id), group, on === true))) return { ok: false, error: "That app is no longer connected. Refresh the page." };
  revalidatePath("/admin/connector");
  return { ok: true };
}

/** The owner's answer to an app that wants to connect. Everything it sent is checked again here. */
export async function answerConnector(params: Params, _: { error?: string }, form: FormData): Promise<{ error?: string }> {
  const me = await owner();
  if (!me) return { error: OWNER_ONLY.error };
  const u = urls();
  const checked = await checkRequest(db, params, u.resource);
  if ("problem" in checked) return { error: checked.problem };
  let answer: Record<string, string> = { error: "access_denied" };
  if (form.get("answer") === "connect") {
    // Anything but the exact word for entries means reads only.
    const code = await createCode(db, me.id, checked.app, params, form.get("access") === "write", u.resource, new Date());
    if (!code) return { error: "The connection is switched off, or this account can no longer approve it." };
    answer = { code };
  }
  redirect(backTo(params.redirectUri, { ...answer, state: params.state }, u.origin));
}
