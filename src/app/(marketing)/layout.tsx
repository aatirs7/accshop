import { SiteNav } from "@/components/marketing/site-nav";
import { SiteFooter } from "@/components/marketing/site-footer";
import { TrustTicker } from "@/components/marketing/trust-ticker";
import { db } from "@/lib/db";
import { etaText, getDelivery, targetText } from "@/lib/delivery-window";
import { VisitCounter } from "@/components/marketing/visit-counter";
import { FaqChat } from "@/components/marketing/faq-chat";
import { cardState } from "@/lib/payments/blitz";
import { paymentCopy } from "@/lib/payments/copy";

export default async function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [card, delivery] = await Promise.all([cardState(), getDelivery(db)]);
  return (
    <>
      <VisitCounter />
      <SiteNav />
      <TrustTicker />
      <div className="flex-1">{children}</div>
      <SiteFooter />
      <FaqChat paymentAnswer={paymentCopy(card).faq} deliveryEstimate={etaText(delivery)} deliveryTarget={targetText(delivery)} />
    </>
  );
}
