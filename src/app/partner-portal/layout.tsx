import type { Metadata } from "next";
import { requirePortalOn } from "@/lib/portal/gate";
import { SiteFooter } from "@/components/marketing/site-footer";

export const metadata: Metadata = {
  title: "Partner portal",
  robots: { index: false, follow: false },
};

/** The whole portal 404s while PARTNER_PORTAL is off. Each page checks again itself. */
export default async function PartnerPortalLayout({ children }: { children: React.ReactNode }) {
  await requirePortalOn();
  return (
    <div className="flex min-h-screen flex-col">
      {children}
      <SiteFooter />
    </div>
  );
}
