import Link from "next/link";
import { env } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { publicPage } from "@/lib/seo";

export const metadata = publicPage("/contact", "Contact", "Questions before you buy, order support or warranty help. Reach the ACCSHOPP team.");

export default function ContactPage() {
  return (
    <main className="bg-atmosphere">
      <div className="mx-auto max-w-3xl px-4 py-20 sm:px-6">
        <div className="text-center">
          <p className="text-sm uppercase tracking-[0.2em] text-brand-gold">
            Support
          </p>
          <h1 className="mt-2 font-display text-4xl font-medium sm:text-5xl">
            Talk to a human
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-muted-foreground text-balance">
            Questions before you buy, order support, or warranty help.
          </p>
        </div>
        <div className="mt-12 grid gap-6 sm:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="font-display text-xl">
                Order &amp; warranty support
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm text-muted-foreground">
              <p>
                Already a customer? The fastest path is your dashboard, file
                warranty claims and track orders there.
              </p>
              <Button asChild variant="outline">
                <Link href="/dashboard">Open dashboard</Link>
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="font-display text-xl">
                Wholesale &amp; partners
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm text-muted-foreground">
              <p>
                Buying for a mentorship program or need 5 or more accounts?
                Tell us your volume and we&apos;ll reply with private pricing.
              </p>
              <Button asChild variant="outline">
                <Link href="/bulk">Ask for wholesale pricing</Link>
              </Button>
            </CardContent>
          </Card>
        </div>
        <p className="mt-10 text-center text-sm text-muted-foreground">
          Or email{" "}
          <a href={`mailto:${env.SUPPORT_EMAIL}`} className="text-brand-gold underline">
            {env.SUPPORT_EMAIL}
          </a>
          . Include your order code if you have one, and never send a password.
        </p>
      </div>
    </main>
  );
}
