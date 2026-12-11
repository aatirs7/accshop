import { SiteNav } from "@/components/marketing/site-nav";
import { SiteFooter } from "@/components/marketing/site-footer";
import { TrustTicker } from "@/components/marketing/trust-ticker";
import { FaqChat } from "@/components/marketing/faq-chat";
import { socialProof } from "@/lib/db/queries/public";
import { blitzLive } from "@/lib/payments/blitz";
import { paymentCopy } from "@/lib/payments/copy";

export default async function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [{ accountsSold }, card] = await Promise.all([socialProof(), blitzLive()]);
  return (
    <>
      <SiteNav />
      <TrustTicker accountsSold={accountsSold} />
      <div className="flex-1">{children}</div>
      <SiteFooter />
      <FaqChat paymentAnswer={paymentCopy(card).faq} />
    </>
  );
}
