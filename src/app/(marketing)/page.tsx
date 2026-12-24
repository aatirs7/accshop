export const dynamic = "force-dynamic";
import type { Metadata } from "next";
import Link from "next/link";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { products, testimonials } from "@/lib/db/schema";
import { etaText, getDelivery, targetText } from "@/lib/delivery-window";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ProcessSteps } from "@/components/marketing/process-steps";
import { cardState } from "@/lib/payments/blitz";
import { paymentCopy } from "@/lib/payments/copy";
import { StatPills } from "@/components/marketing/stat-pills";
import { BenefitGrid } from "@/components/marketing/benefit-grid";
import { GuaranteeBanner } from "@/components/marketing/guarantee-banner";
import { AccountExamples } from "@/components/marketing/account-examples";
import { TestimonialsCarousel } from "@/components/marketing/testimonials-carousel";
import { SITE_DESCRIPTION } from "@/lib/seo";

export const metadata: Metadata = { description: SITE_DESCRIPTION, alternates: { canonical: "/" } };

export default async function HomePage() {
  const [catalog, featured, delivery] = await Promise.all([
    db.query.products.findMany({
      where: eq(products.active, true),
      orderBy: asc(products.sort),
    }),
    db.query.testimonials.findMany({
      where: eq(testimonials.published, true),
      orderBy: desc(testimonials.createdAt),
      limit: 8,
    }),
    getDelivery(db),
  ]);
  const flagship = catalog[0];

  return (
    <main>
      {/* Hero */}
      <section className="bg-atmosphere relative overflow-hidden">
        <div className="mx-auto flex max-w-6xl flex-col items-center px-4 pb-20 pt-24 text-center sm:px-6 sm:pt-32">
          <Badge
            variant="outline"
            className="border-brand-gold/40 text-brand-gold"
          >
            For TikTok Shop affiliates, coaches and teams
          </Badge>
          <h1 className="mt-6 max-w-3xl font-display text-5xl font-medium leading-[1.05] text-balance sm:text-7xl">
            Established TikTok Affiliate accounts,{" "}
            <em className="text-brand-gold">ready to earn.</em>
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground text-balance">
            Accounts with 100K+ followers, checked before delivery and backed by a 14-day replacement warranty on every order.
          </p>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
            <Button
              asChild
              size="lg"
              className="h-14 rounded-full px-9 text-base font-semibold shadow-lg shadow-brand-gold/20 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-brand-gold/30"
            >
              <Link href={flagship ? `/accounts/${flagship.slug}` : "/accounts"}>
                Buy an account
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="rounded-full">
              <Link href="/bulk">Wholesale for coaches and teams, 5+ accounts</Link>
            </Button>
          </div>
          {/* Trust-stat pills */}
          <div className="mt-10">
            <StatPills />
          </div>
          {/* Trust bar */}
          <dl className="mt-14 grid w-full max-w-2xl grid-cols-3 gap-6 border-t border-border/60 pt-8">
            {[
              ["100K+", "followers per account"],
              ["14-day", "replacement warranty"],
              [`${delivery.hours} ${delivery.hours === 1 ? "hour" : "hours"}`, "estimated delivery"],
            ].map(([stat, label]) => (
              <div key={label}>
                <dt className="font-display text-2xl text-brand-gold sm:text-3xl">
                  {stat}
                </dt>
                <dd className="mt-1 text-xs text-muted-foreground sm:text-sm">
                  {label}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-sm text-muted-foreground text-balance">
            Estimated delivery: {etaText(delivery)}. Our usual target: {targetText(delivery)}.
          </p>
        </div>
      </section>

      <div className="gold-hairline mx-auto max-w-6xl" />

      {/* What an account looks like */}
      <AccountExamples />

      {/* Account benefits */}
      <BenefitGrid />

      {/* Warranty */}
      <GuaranteeBanner />

      {/* Testimonials carousel */}
      {featured.length > 0 && (
        <TestimonialsCarousel
          testimonials={featured.map((t) => ({
            id: t.id,
            authorName: t.authorName,
            authorHandle: t.authorHandle,
            headline: t.headline,
            content: t.content,
            rating: t.rating,
            createdAt: t.createdAt,
            imageUrl: t.imageUrl,
          }))}
        />
      )}
      <div className="mb-4 text-center">
        <Button asChild variant="outline">
          <Link href="/testimonials">Read all testimonials →</Link>
        </Button>
      </div>

      {/* Process */}
      <section className="border-y border-border/60 bg-brand-raised/40">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="text-center">
            <p className="text-sm uppercase tracking-[0.2em] text-brand-gold">
              How it works
            </p>
            <h2 className="mx-auto mt-2 max-w-lg font-display text-3xl font-medium sm:text-4xl">
              From checkout to posting in four steps
            </h2>
          </div>
          <div className="mt-12">
            <ProcessSteps payStep={paymentCopy(await cardState()).step} />
          </div>
        </div>
      </section>

      {/* Partner teaser */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        <div className="bg-atmosphere overflow-hidden rounded-2xl border border-brand-gold/25 p-10 text-center sm:p-14">
          <div className="mx-auto max-w-2xl">
            <p className="text-sm uppercase tracking-[0.2em] text-brand-gold">
              Coach &amp; mentor program
            </p>
            <h2 className="mt-3 font-display text-3xl font-medium sm:text-4xl">
              Supply your whole mentorship program
            </h2>
            <p className="mt-4 leading-relaxed text-muted-foreground text-balance">
              Private wholesale pricing from 5 accounts. If your students buy
              direct instead, the partner program pays referral commission on
              eligible retail orders.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-4">
              <Button asChild>
                <Link href="/bulk">Ask for wholesale pricing</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/partners">Partner program</Link>
              </Button>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
