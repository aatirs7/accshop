import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WarmUpGuide } from "@/components/account-delivery/warm-up-guide";
import { deliveryEmailsOn } from "@/lib/account-delivery/config";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { PRIVATE } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Warm-up guide", robots: PRIVATE };

/** Reached from the delivery email, and open only while those emails are on. */
export default async function WarmUpGuidePage() {
  if (!(await deliveryEmailsOn(db))) notFound();
  return (
    <main className="bg-atmosphere min-h-screen">
      <WarmUpGuide supportEmail={env.SUPPORT_EMAIL} />
    </main>
  );
}
