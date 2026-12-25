import { render } from "@react-email/components";
import { AccessDemo, EmailFrame } from "@/components/account-delivery/preview";
import { WarmUpGuide } from "@/components/account-delivery/warm-up-guide";
import { AccountDeliverySwitch } from "@/components/admin/account-delivery-switch";
import { PageHeader } from "@/components/crm/page-header";
import { deliveryServerOn, ownerSwitchOn } from "@/lib/account-delivery/config";
import { codeEmail, deliveryEmail } from "@/lib/account-delivery/mail";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { signInSteps, stockFieldsFor } from "@/lib/inventory/shared";
import { WARRANTY_DAYS } from "@/lib/orders/status";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account delivery" };

const INVENTED: Record<string, string> = { username: "invented_username", contact: "invented@example.test", accountPassword: "Invented-Password-1", codeAccess: "Invented-Inbox-1" };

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
  const fields = stockFieldsFor({ reviewStatus: "approved", contactKind: "email", codeMethod: "mailbox_password" }).flatMap((f) => (INVENTED[f.field] ? [{ field: f.field, label: f.label, value: INVENTED[f.field] }] : []));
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
      <section id="page" className="space-y-4">
        <h2 className="text-center font-display text-2xl">The buyer&apos;s private page</h2>
        <p className="text-center text-sm text-muted-foreground">Try it: any 6 digits open it here.</p>
        <AccessDemo
          supportEmail={env.SUPPORT_EMAIL}
          view={{ state: "open", orderCode: "ACC-SAMPLE", product, until: now.toISOString(), units: [1, 2].map((n) => ({ id: String(n), label: `Account ${n}`, warranty: `Warranty: ${dates}`, state: "ready" as const })) }}
          details={{ fields, steps: signInSteps("email", "mailbox_password") }}
        />
      </section>
      <section id="guide" className="space-y-4">
        <h2 className="text-center font-display text-2xl">The warm-up guide the email links to</h2>
        <div className="bg-atmosphere rounded-xl border border-border/60">
          <WarmUpGuide supportEmail={env.SUPPORT_EMAIL} />
        </div>
      </section>
    </div>
  );
}
