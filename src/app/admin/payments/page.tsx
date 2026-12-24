import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { blitzPublicSettings } from "@/lib/payments/blitz";
import { disconnectBlitz } from "@/actions/admin/payments";
import { ActionButton } from "@/components/admin/action-button";
import { BlitzSettingsForm } from "@/components/admin/blitz-settings-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payments" };

const time = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function PaymentsPage() {
  await requireAdminPage();
  const [s, recent] = await Promise.all([
    blitzPublicSettings(),
    db
      .select({ orderCode: orders.orderCode, totalCents: orders.totalCents, paymentStatus: orders.paymentStatus, createdAt: orders.createdAt, paidAt: orders.paidAt })
      .from(orders)
      .where(eq(orders.paymentMethod, "blitz"))
      .orderBy(desc(orders.createdAt))
      .limit(15),
  ]);
  const live = s.enabled && !!s.keyHint;
  const webhookUrl = `${env.APP_URL}/api/blitz/webhook`;
  const status = live
    ? `Card checkout is on${s.keyMode === "test" ? " (test key, no real money)" : ""}`
    : s.keyHint
      ? "Card payments are paused, buyers pay with PayPal or Venmo"
      : "Not connected";

  return (
    <div className="space-y-8">
      <PageHeader
        marker="payments"
        title="Blitz"
        description={<>Card checkout. When it&apos;s on, buyers press Buy now, pay by card, and the order marks itself paid. No more checking payments by hand.</>}
      />
      <div className="mx-auto grid max-w-3xl gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{status}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <BlitzSettingsForm enabled={s.enabled} processor={s.processor} keyHint={s.keyHint} hasWebhookSecret={s.hasWebhookSecret} />
            <div className="space-y-1.5 rounded-lg border border-border/60 p-4 text-sm">
              <p className="font-medium">Webhook URL for Blitz</p>
              <p className="text-xs text-muted-foreground">In Blitz, add a webhook with this URL and the event checkout.completed, then paste its signing secret above.</p>
              <code className="block break-all rounded bg-muted px-2 py-1.5 text-xs">{webhookUrl}</code>
            </div>
            {s.keyHint && (
              <div className="flex justify-center">
                <ActionButton action={disconnectBlitz} variant="ghost" confirmText="Remove the saved Blitz key and turn card checkout off?" successText="Disconnected">
                  Disconnect Blitz
                </ActionButton>
              </div>
            )}
          </CardContent>
        </Card>

        <section className="space-y-2">
          <SectionLabel>recent card orders</SectionLabel>
          {recent.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground">No card orders yet.</p>
          ) : (
            <ul className="divide-y divide-border/60 rounded-xl border bg-card">
              {recent.map((o) => (
                <li key={o.orderCode}>
                  <Link href={`/admin/orders/${o.orderCode}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-muted/40">
                    <span className="font-mono">{o.orderCode}</span>
                    <span className="text-muted-foreground">{time(o.paidAt ?? o.createdAt)}</span>
                    <span>{formatMoney(o.totalCents)}</span>
                    <span className={o.paymentStatus === "paid" ? "text-brand-gold" : "text-muted-foreground"}>
                      {o.paymentStatus === "paid" ? "Paid" : o.paymentStatus === "cancelled" ? "Not paid" : "Waiting"}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
