import Link from "next/link";
import { env } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { publicPage } from "@/lib/seo";
import { whatsappLink } from "@/lib/whatsapp";

export const metadata = publicPage("/contact", "Contact", "Questions before you buy, order support or warranty help. Reach the ACCSHOPP team.");

export default function ContactPage() {
  const whatsapp = whatsappLink(env.WHATSAPP_NUMBER);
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
                Already ordered? Type your order code to see where it is. No
                sign-in needed.
              </p>
              <form action="/checkout/success" className="flex gap-2">
                <Input name="oc" required minLength={3} maxLength={40} aria-label="Order code" placeholder="Order code" autoComplete="off" autoCapitalize="characters" className="h-11 uppercase placeholder:normal-case" />
                <Button type="submit" variant="outline" className="h-11">Check</Button>
              </form>
              <p>
                Problem with an account?{" "}
                <Link href="/warranty#claim" className="text-brand-gold underline">File a warranty claim</Link>
              </p>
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
          {whatsapp && (
            <>
              {" or "}
              <a href={whatsapp} rel="noopener noreferrer" className="text-brand-gold underline">
                message us on WhatsApp
              </a>
            </>
          )}
          . Include your order code if you have one, and never send a password.
        </p>
      </div>
    </main>
  );
}
