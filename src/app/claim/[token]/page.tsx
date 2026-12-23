import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ClaimCard } from "@/components/delivery/claim-card";
import { db } from "@/lib/db";
import { claimCookie } from "@/lib/delivery/claim-cookies";
import { claimView } from "@/lib/delivery/claims";
import { deliveryOn, requireDelivery } from "@/lib/delivery/config";
import { liveDelivery } from "@/lib/delivery/live";

export const dynamic = "force-dynamic";

// Private: never indexed, and the title says nothing about what is inside.
export const metadata: Metadata = { title: "Open securely", robots: { index: false, follow: false } };

/** The page behind the button in a ticket. Opening it only reads: nothing is claimed until the student asks for the details. */
export default async function ClaimPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ signin?: string }> }) {
  await requireDelivery(() => deliveryOn(db, "claims"));
  const { token } = await params;
  const { signin } = await searchParams;
  const view = await claimView(db, liveDelivery().reader, token, (await cookies()).get(claimCookie())?.value);
  return (
    <main className="bg-atmosphere flex min-h-screen items-center justify-center px-4 py-10">
      <ClaimCard
        state={view.state}
        partnerName={view.partnerName}
        until={view.until?.toISOString() ?? null}
        token={token}
        note={signin === "cancelled" ? "You stopped the Discord sign-in. Nothing was used up." : signin === "failed" ? "Discord could not sign you in. Try again in a minute." : null}
      />
    </main>
  );
}
