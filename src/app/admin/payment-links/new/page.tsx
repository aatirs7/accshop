import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { wholesaleFormData } from "@/lib/wholesale/form-data";
import { WholesaleLinkForm } from "@/components/admin/wholesale";
import { PageHeader } from "@/components/crm/page-header";
import { Card, CardContent } from "@/components/ui/card";

export const dynamic = "force-dynamic";
export const metadata = { title: "New payment link" };

/**
 * New, Payment link: the same Create payment link form that was on the
 * Overview and is still on each partner's page. Same action, same checks.
 */
export default async function NewPaymentLinkPage({ searchParams }: { searchParams: Promise<{ partner?: string }> }) {
  await requireAdminPage();
  const [form, { partner }] = await Promise.all([wholesaleFormData(), searchParams]);
  const fixed = partner && form.partners.some((p) => p.id === partner) ? partner : undefined;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        marker="new"
        title="New payment link"
        back={{ href: "/admin/orders?type=link", label: "payment links" }}
        description="For an approved partner at an agreed price. It counts in revenue only once the payment is confirmed."
      />
      <Card>
        <CardContent className="py-6">
          {form.partners.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground">
              No approved partners yet. <Link href="/admin/partners?new=partner" className="underline">Create a partner</Link> first.
            </p>
          ) : (
            <WholesaleLinkForm {...form} partnerId={fixed} />
          )}
        </CardContent>
      </Card>
      <p className="text-center text-sm text-muted-foreground">
        New coach? <Link href="/admin/partners?new=partner" className="underline underline-offset-4">Create the partner</Link>, then come back here.
      </p>
    </div>
  );
}
