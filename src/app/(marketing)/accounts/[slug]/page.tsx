export const dynamic = "force-dynamic";
import { blitzLive } from "@/lib/payments/blitz";
import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productImages, productVariants, products, testimonials } from "@/lib/db/schema";
import { Badge } from "@/components/ui/badge";
import { TestimonialCard } from "@/components/marketing/testimonial-card";
import { MarqueeRow } from "@/components/marketing/marquee-row";
import { ProductGallery } from "@/components/marketing/product-gallery";
import { activeRailsSentence } from "@/lib/payments/app-rails";
import { canTake, getDelivery, windowText } from "@/lib/delivery-window";
import { ProductBuyBox } from "@/components/marketing/product-buy-box";
import { env } from "@/lib/env";
import { PRIVATE, productData, publicPage } from "@/lib/seo";

const findProduct = cache((slug: string) =>
  db.query.products.findFirst({ where: and(eq(products.slug, slug), eq(products.active, true)) }),
);

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const product = await findProduct(slug);
  if (!product) return { robots: PRIVATE };
  return publicPage(`/accounts/${product.slug}`, product.name, `${product.followerMin.toLocaleString("en-US")}+ followers, TikTok Shop Affiliate eligible, checked before delivery. See the price, the estimated delivery time and the 14-day replacement warranty.`);
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = await findProduct(slug);
  if (!product) notFound();

  const [images, variants, quotes] = await Promise.all([
    db.query.productImages.findMany({
      where: eq(productImages.productId, product.id),
      orderBy: asc(productImages.sort),
    }),
    db.query.productVariants.findMany({
      where: eq(productVariants.productId, product.id),
      orderBy: asc(productVariants.sort),
    }),
    db.query.testimonials.findMany({
      where: eq(testimonials.published, true),
      orderBy: asc(testimonials.sort),
    }),
  ]);

  const delivery = (await canTake(db, 1)) ? windowText(await getDelivery(db)) : null;
  const data = productData({
    name: product.name,
    description: product.description,
    url: `${env.APP_URL}/accounts/${product.slug}`,
    image: images[0] ? new URL(images[0].url, env.APP_URL).href : null,
    priceCents: product.retailPriceCents + (variants[0]?.priceDeltaCents ?? 0),
    accepting: delivery !== null,
  });

  return (
    <main className="bg-atmosphere">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: data }} />
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
        {/* Mobile: image, title, buy option first (order-*), extra details
            pushed below. Desktop: title/gallery/details in the left column,
            buy box sticky in the right column (grid placement). */}
        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[1.2fr_1fr] lg:gap-x-12 lg:gap-y-10">
          <div className="order-2 lg:order-none lg:col-start-1 lg:row-start-1">
            <Badge
              variant="outline"
              className="border-brand-gold/40 text-brand-gold"
            >
              TikTok Shop account
            </Badge>
            <h1 className="mt-4 font-display text-4xl font-medium leading-tight sm:text-5xl">
              {product.name}
            </h1>
          </div>

          <div className="order-1 lg:order-none lg:col-start-1 lg:row-start-2">
            <ProductGallery
              images={images.map((i) => ({ id: i.id, url: i.url }))}
              tierLabel={product.tierLabel}
              alt={product.name}
            />
          </div>

          <div className="order-3 lg:order-none lg:col-start-2 lg:row-start-1">
            <ProductBuyBox
              slug={product.slug}
              basePriceCents={product.retailPriceCents}
              delivery={delivery}
              variants={variants.map((v) => ({
                id: v.id,
                label: v.label,
                priceDeltaCents: v.priceDeltaCents,
              }))}
              payMethods={(await blitzLive()) ? "card" : activeRailsSentence()}
            />
          </div>

          <div className="order-4 lg:order-none lg:col-start-1 lg:row-start-3">
            <p className="max-w-xl leading-relaxed text-muted-foreground">
              {product.description}
            </p>
            <ul className="mt-8 grid gap-3 text-sm sm:grid-cols-2">
              {[
                `${product.followerMin.toLocaleString()}+ followers`,
                "TikTok Shop Affiliate eligible",
                "Aged & warmed before sale",
                "Full credentials + linked email",
                "Step-by-step warmup guide",
                "14-day replacement warranty",
              ].map((f) => (
                <li key={f} className="flex gap-2">
                  <span className="text-brand-gold">✦</span>
                  {f}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {quotes.length > 0 && (
          <div className="mt-16">
            <h2 className="font-display text-2xl font-medium sm:text-3xl">
              What buyers are saying
            </h2>
            <div className="mt-6">
              <MarqueeRow
                items={quotes}
                keyFor={(t) => t.id}
                renderItem={(t) => (
                  <div className="w-[300px] sm:w-[340px]">
                    <TestimonialCard t={t} />
                  </div>
                )}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
