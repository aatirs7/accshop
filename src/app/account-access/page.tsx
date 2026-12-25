import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessPage } from "@/components/account-delivery/access-card";
import { deliveryEmailsOn } from "@/lib/account-delivery/config";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { PRIVATE } from "@/lib/seo";

export const dynamic = "force-dynamic";
// Private: never indexed, no address handed to the next site, and a title that says nothing.
export const metadata: Metadata = { title: "Your private page", robots: PRIVATE, referrer: "no-referrer" };

export default async function AccountAccessPage() {
  if (!(await deliveryEmailsOn(db))) notFound();
  return (
    <main className="bg-atmosphere flex min-h-screen items-center justify-center px-4 py-10">
      <AccessPage supportEmail={env.SUPPORT_EMAIL} />
    </main>
  );
}
