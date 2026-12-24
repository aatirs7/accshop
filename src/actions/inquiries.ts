"use server";

import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { bulkInquiries, partnerApplications } from "@/lib/db/schema";
import { adminEmails, env } from "@/lib/env";
import { sendEmail } from "@/lib/email/resend";
import { sendPushToAdmins } from "@/lib/push/send";
import { AdminNotifyEmail } from "@/lib/email/templates";
import { notArchived } from "@/lib/inquiries/archive";

const bulkInquirySchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  company: z.string().trim().max(200).optional(),
  quantityInterest: z.string().trim().max(100).optional(),
  contactBy: z.string().trim().max(200).optional(),
  timing: z.string().trim().max(100).optional(),
  message: z.string().trim().max(2000).optional(),
  // Hidden from people. Only a bot fills it in.
  website: z.string().max(500).optional(),
});

const partnerApplicationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  tiktokHandle: z.string().trim().min(1).max(100),
  otherSocials: z.string().trim().max(300).optional(),
  estWeeklyVolume: z.string().trim().max(100).optional(),
  message: z.string().trim().max(2000).optional(),
});

export type FormResult = { ok: true } | { ok: false; error: string };

async function notifyAdmins(heading: string, lines: string[], path: string) {
  await Promise.all(
    adminEmails.map((to) =>
      sendEmail({
        kind: "team",
        to,
        subject: heading,
        react: AdminNotifyEmail({ heading, lines, url: `${env.APP_URL}${path}` }),
        text: `${heading}\n\n${lines.join("\n")}\n\n${env.APP_URL}${path}`,
      }),
    ),
  );
}

/** Never stops the form: the lead is already saved. */
async function alertPhone(title: string, body: string, url = "/admin/inquiries") {
  try {
    await sendPushToAdmins({ title, body, url });
  } catch (e) {
    console.error("[inquiry alert]", e instanceof Error ? e.message : e);
  }
}

export async function submitBulkInquiry(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const parsed = bulkInquirySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { ok: false, error: "Please check your name and email and try again." };
  }
  const d = parsed.data;
  if (d.website) return { ok: true };
  const message = [d.timing && `Timing: ${d.timing}`, d.contactBy && `Best contact: ${d.contactBy}`, d.message].filter(Boolean).join("\n") || null;
  const email = d.email.toLowerCase();
  // One open lead per person: asking again within 30 days adds to it.
  const saved = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"inquiry:" + email}))`);
    const [open] = await tx
      .select()
      .from(bulkInquiries)
      .where(and(eq(sql`lower(${bulkInquiries.email})`, email), eq(bulkInquiries.status, "new"), notArchived, gte(bulkInquiries.createdAt, new Date(Date.now() - 30 * 86_400_000))))
      .orderBy(desc(bulkInquiries.createdAt))
      .limit(1);
    if (!open) {
      await tx.insert(bulkInquiries).values({ name: d.name, email, company: d.company || null, quantityInterest: d.quantityInterest || null, message });
      return "new" as const;
    }
    const same = (open.quantityInterest ?? "") === (d.quantityInterest ?? "") && (!message || (open.message ?? "").includes(message));
    if (same) return "same" as const;
    const added = [`Asked again. Wants: ${d.quantityInterest || "not said"}`, message].filter(Boolean).join("\n");
    await tx
      .update(bulkInquiries)
      .set({ company: open.company ?? (d.company || null), message: [open.message, added].filter(Boolean).join("\n\n").slice(0, 6000) })
      .where(eq(bulkInquiries.id, open.id));
    return "added" as const;
  });
  if (saved === "same") return { ok: true };
  // The phone is the alert that works without shop email. No name or address in it.
  await alertPhone(saved === "new" ? "New inquiry" : "An inquiry has more details", d.quantityInterest ? `Wants: ${d.quantityInterest}` : "Open it to see what they need.");
  await notifyAdmins(
    "New bulk order inquiry",
    [
      `From: ${parsed.data.name} <${parsed.data.email}>`,
      parsed.data.company ? `Company: ${parsed.data.company}` : "",
      parsed.data.quantityInterest
        ? `Quantity: ${parsed.data.quantityInterest}`
        : "",
      parsed.data.message ?? "",
    ].filter(Boolean),
    "/admin/inquiries",
  );
  return { ok: true };
}

export async function submitPartnerApplication(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const parsed = partnerApplicationSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { ok: false, error: "Please check the required fields and try again." };
  }
  await db.insert(partnerApplications).values(parsed.data);
  await alertPhone("New partner application", parsed.data.estWeeklyVolume ? `About ${parsed.data.estWeeklyVolume} accounts a week` : "Open it to review.", "/admin/applications");
  await notifyAdmins(
    "New partner application",
    [
      `From: ${parsed.data.name} <${parsed.data.email}>`,
      `TikTok: ${parsed.data.tiktokHandle}`,
      parsed.data.estWeeklyVolume
        ? `Est. weekly volume: ${parsed.data.estWeeklyVolume}`
        : "",
      parsed.data.message ?? "",
    ].filter(Boolean),
    "/admin/applications",
  );
  return { ok: true };
}
