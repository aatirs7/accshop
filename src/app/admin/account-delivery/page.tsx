import { render } from "@react-email/components";
import { EmailFrame } from "@/components/account-delivery/preview";
import { AccountDeliverySwitch } from "@/components/admin/account-delivery-switch";
import { PageHeader } from "@/components/crm/page-header";
import { Button } from "@/components/ui/button";
import { deliveryServerOn, ownerSwitchOn } from "@/lib/account-delivery/config";
import { codeEmail, deliveryEmail } from "@/lib/account-delivery/mail";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { WARRANTY_DAYS } from "@/lib/orders/status";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account delivery" };

/** The switch, and everything a buyer would see, with invented data. The preview sends nothing and works while the switch is off. */
export default async function AccountDeliveryPage() {
  await requireAdminPage();
  const on = await ownerSwitchOn(db);
  const now = new Date();
  const dates = `${formatDate(now)} to ${formatDate(new Date(now.getTime() + WARRANTY_DAYS * 86_400_000))}`;
  const product = "TikTok Affiliate Account, 100K Tier";
  const first = deliveryEmail({ orderCode: "ACC-SAMPLE", product, count: 2, total: 3, reissue: false, warranty: [dates] }, "preview");
  const again = deliveryEmail({ orderCode: "ACC-SAMPLE", product, count: 2, total: 3, reissue: true, warranty: [dates] }, "preview");
  const code = codeEmail("482913");
  const [firstHtml, againHtml, codeHtml] = await Promise.all([render(first.react), render(again.react), render(code.react)]);
  const mails = [
    { id: "delivery", title: "The delivery email", html: firstHtml, subject: first.subject },
    { id: "code", title: "The code email", html: codeHtml, subject: code.subject },
    { id: "again", title: "The email with a new link", html: againHtml, subject: again.subject },
  ];
  return (
    <div className="space-y-12">
      <PageHeader back={{ href: "/admin/orders", label: "Orders" }} marker="delivery" title="Account delivery" description="Hand paid accounts to the buyer with a private link. The sign-in details stay out of the email." />
      <AccountDeliverySwitch on={on} server={deliveryServerOn()} />
      <p className="mx-auto max-w-xl rounded-lg border border-brand-warning/50 p-3 text-center text-sm text-brand-warning">Preview from here down. The order, the code and every detail are invented. Nothing is saved and nothing is sent.</p>
      {mails.map((m) => (
        <section key={m.id} id={m.id} className="space-y-4">
          <h2 className="text-center font-display text-2xl">{m.title}</h2>
          <p className="text-center text-sm text-muted-foreground">
            From {env.EMAIL_FROM ?? "ACCSHOPP"}, replies to {env.SUPPORT_EMAIL}
            <span className="block">Subject: {m.subject}</span>
          </p>
          <EmailFrame html={m.html} title={m.title} />
        </section>
      ))}
      <section id="page" className="space-y-4 text-center">
        <h2 className="font-display text-2xl">The buyer&apos;s private page and the warm-up guide</h2>
        <p className="text-sm text-muted-foreground">They open on their own, exactly as a buyer sees them, with invented details.</p>
        <Button asChild className="h-11">
          <a href="/account-access/preview" target="_blank" rel="noreferrer">
            Open the buyer&apos;s page
          </a>
        </Button>
      </section>
    </div>
  );
}
