import { requireAdminPage } from "@/lib/auth-helpers";
import { accentColour } from "@/lib/portal/brand";
import { signInSteps, stockFieldsFor } from "@/lib/inventory/shared";
import { PageHeader } from "@/components/crm/page-header";
import { DeliveryPreview } from "@/components/delivery/delivery-preview";

export const dynamic = "force-dynamic";
export const metadata = { title: "Delivery preview" };

const INVENTED: Record<string, string> = { username: "invented_username", contact: "invented@example.test", accountPassword: "Invented-Password-1", codeAccess: "Invented-Inbox-1" };

/** The whole delivery flow with invented data, for the owner only. It reads nothing, saves nothing and works while every switch is off. */
export default async function DeliveryPreviewPage() {
  await requireAdminPage();
  const fields = stockFieldsFor({ reviewStatus: "approved", contactKind: "email", codeMethod: "mailbox_password" }).flatMap((f) => (INVENTED[f.field] ? [{ field: f.field, label: f.label, value: INVENTED[f.field] }] : []));
  return (
    <div className="space-y-6" style={{ "--brand-gold": accentColour("gold") } as React.CSSProperties}>
      <PageHeader back={{ href: "/admin/support", label: "Support bot" }} marker="preview" title="Ticket delivery" description="The whole way from your partner to the student, as each of them would see it." />
      <p className="mx-auto max-w-xl rounded-lg border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">Preview only. Every person, ticket and detail here is invented. Nothing is saved and nothing is sent.</p>
      <DeliveryPreview now={new Date().toISOString()} demo={{ ok: true, first: true, fields, steps: signInSteps("email", "mailbox_password"), accessEndsAt: "" }} />
    </div>
  );
}
