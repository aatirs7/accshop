import { requireAdminPage } from "@/lib/auth-helpers";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productImages, productVariants, products } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DeliveryWindowForm } from "@/components/admin/delivery-window-form";
import { etaText, getDelivery, recentDeliveries, targetText, unitsWaiting } from "@/lib/delivery-window";
import { ProductEditor } from "@/components/admin/product-editor";
import { PageHeader } from "@/components/crm/page-header";

export default async function AdminProductsPage() {
  await requireAdminPage();
  const catalog = await db.query.products.findMany({
    orderBy: asc(products.sort),
  });

  const [delivery, waiting, past] = await Promise.all([getDelivery(db), unitsWaiting(db), recentDeliveries(db)]);

  const editors = await Promise.all(
    catalog.map(async (p) => {
      const [images, variants] = await Promise.all([
        db.query.productImages.findMany({
          where: eq(productImages.productId, p.id),
          orderBy: asc(productImages.sort),
        }),
        db.query.productVariants.findMany({
          where: eq(productVariants.productId, p.id),
          orderBy: asc(productVariants.sort),
        }),
      ]);
      return { product: p, images, variants };
    }),
  );

  return (
    <div className="space-y-6">
      <PageHeader marker="products" title="Products" description={<>Pricing, delivery estimate, featured flag, gallery images, and variants. New tiers are added by seeding a new product row.</>} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Delivery estimate</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Buyers see &quot;Available to order. Estimated delivery: {etaText(delivery)}. Our usual target: {targetText(delivery)}&quot;. They never see stock numbers. Orders already placed keep the estimate they were given. Above the limit, or with orders off, they can leave their email instead.
          </p>
          <DeliveryWindowForm maxHours={delivery.hours} targetMinHours={delivery.targetMinHours} targetMaxHours={delivery.targetMaxHours} capacity={delivery.capacity} accepting={delivery.accepting} />
          <p className="text-xs text-muted-foreground">
            Only you see this: {waiting} {waiting === 1 ? "account is" : "accounts are"} paid for and waiting.{" "}
            {past ? `Your last ${past.n} delivered orders took ${past.medianHours} hours in the middle and ${past.slowestHours} at the slowest, by the dates on record.` : "No delivered orders on record yet."}
            {past && past.medianHours > delivery.hours && " That is slower than the estimate buyers see."}
          </p>
        </CardContent>
      </Card>

      {editors.map(({ product, images, variants }) => (
        <Card key={product.id}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-3 text-base">
              {product.name}
              <Badge variant="outline">{product.tierLabel}</Badge>
              <span className="text-sm font-normal text-brand-gold">
                {formatMoney(product.retailPriceCents)}
              </span>
              {product.featured && (
                <Badge
                  variant="outline"
                  className="border-brand-gold/40 text-brand-gold"
                >
                  Featured
                </Badge>
              )}
              {!product.active && <Badge variant="outline">Hidden</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ProductEditor
              product={{
                id: product.id,
                name: product.name,
                slug: product.slug,
                description: product.description,
                retailPriceCents: product.retailPriceCents,
                costCents: product.costCents,
                compareAtPriceCents: product.compareAtPriceCents,
                screenshotUrl: product.screenshotUrl,
                featured: product.featured,
                active: product.active,
                images: images.map((i) => ({ id: i.id, url: i.url })),
                variants: variants.map((v) => ({
                  id: v.id,
                  label: v.label,
                  priceDeltaCents: v.priceDeltaCents,
                })),
              }}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
