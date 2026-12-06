"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth-helpers";
import { audit } from "@/lib/audit";
import { clearBlitzSecrets, confirmBlitzOrder, saveBlitzSettings } from "@/lib/payments/blitz";
import type { ActionResult } from "@/actions/admin/orders";

const schema = z.object({
  apiKey: z.string().max(400).optional(),
  webhookSecret: z.string().max(400).optional(),
  processor: z.enum(["STRIPE", "PAYPAL"]),
  enabled: z.boolean(),
});

/** Save the Blitz box. Secrets are never echoed back or written to the audit log. */
export async function saveBlitz(input: z.infer<typeof schema>): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Please check the form." };
  const r = await saveBlitzSettings({ ...parsed.data, updatedBy: admin.id });
  if (!r.ok) return r;
  await audit({
    actorUserId: admin.id,
    action: "payments.blitz_saved",
    entityType: "payment_settings",
    entityId: "blitz",
    metadata: {
      enabled: parsed.data.enabled,
      processor: parsed.data.processor,
      keyChanged: !!parsed.data.apiKey?.trim(),
      webhookSecretChanged: !!parsed.data.webhookSecret?.trim(),
    },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

export async function disconnectBlitz(): Promise<ActionResult> {
  const admin = await requireAdmin();
  await clearBlitzSecrets(admin.id);
  await audit({ actorUserId: admin.id, action: "payments.blitz_disconnected", entityType: "payment_settings", entityId: "blitz" });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/** "Check payment" on a card order: asks Blitz now instead of waiting for the sweep. */
export async function checkBlitzPayment(orderCode: string): Promise<ActionResult> {
  await requireAdmin();
  try {
    const r = await confirmBlitzOrder(orderCode);
    revalidatePath(`/admin/orders/${orderCode}`);
    switch (r.kind) {
      case "paid":
      case "already":
        return { ok: true };
      case "unpaid":
        return { ok: false, error: `Not paid yet (Blitz says ${r.status.toLowerCase()}).` };
      case "amount_mismatch":
        return { ok: false, error: "Blitz shows a different amount than the order total. Not marked paid; check it in Blitz." };
      default:
        return { ok: false, error: "This isn't a card order." };
    }
  } catch {
    return { ok: false, error: "Couldn't reach Blitz. Try again in a minute." };
  }
}
