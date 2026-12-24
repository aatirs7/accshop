import { VisitCounter } from "@/components/marketing/visit-counter";
import { SiteFooter } from "@/components/marketing/site-footer";
import { PRIVATE } from "@/lib/seo";

export const metadata = { robots: PRIVATE };

export default function CheckoutLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <VisitCounter />
      {children}
      <SiteFooter />
    </>
  );
}
