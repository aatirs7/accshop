import type { Metadata } from "next";
import { AccessDemo } from "@/components/account-delivery/preview";
import { WarmUpGuide } from "@/components/account-delivery/warm-up-guide";
import { requireAdminPage } from "@/lib/auth-helpers";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { signInSteps, stockFieldsFor } from "@/lib/inventory/shared";
import { WARRANTY_DAYS } from "@/lib/orders/status";
import { PRIVATE } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Preview", robots: PRIVATE };

const INVENTED: Record<string, string> = { username: "invented_username", contact: "invented@example.test", accountPassword: "Invented-Password-1", codeAccess: "Invented-Inbox-1" };

/** For the owner only: the buyer's page and guide in the shop's own look, with invented data. Works while the switch is off. */
export default async function AccountAccessPreview() {
  await requireAdminPage();
  const now = new Date();
  const dates = `${formatDate(now)} to ${formatDate(new Date(now.getTime() + WARRANTY_DAYS * 86_400_000))}`;
  const fields = stockFieldsFor({ reviewStatus: "approved", contactKind: "email", codeMethod: "mailbox_password" }).flatMap((f) => (INVENTED[f.field] ? [{ field: f.field, label: f.label, value: INVENTED[f.field] }] : []));
  return (
    <main className="bg-atmosphere min-h-screen">
      <p className="px-4 pt-6 text-center text-sm text-brand-warning">Preview with invented details. Nothing is sent. Any 6 digits open it.</p>
      <div className="flex justify-center px-4 py-10">
        <AccessDemo
          supportEmail={env.SUPPORT_EMAIL}
          view={{ state: "open", orderCode: "ACC-SAMPLE", product: "TikTok Affiliate Account, 100K Tier", until: now.toISOString(), units: [1, 2].map((n) => ({ id: String(n), label: `Account ${n}`, warranty: `Warranty: ${dates}`, state: "ready" as const })) }}
          details={{ fields, steps: signInSteps("email", "mailbox_password") }}
        />
      </div>
      <div id="guide">
        <WarmUpGuide supportEmail={env.SUPPORT_EMAIL} />
      </div>
    </main>
  );
}
