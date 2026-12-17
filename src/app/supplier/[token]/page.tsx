import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { products, suppliers } from "@/lib/db/schema";
import { listSupplierSubmissions } from "@/lib/inventory/store";
import { callerKey, isLockedOut, recordAttempt } from "@/lib/inventory/throttle";
import { formatDate } from "@/lib/format";
import { SupplierBatchForm } from "@/components/supplier/account-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Add accounts",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SupplierPortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const key = await callerKey();
  if (await isLockedOut(key)) notFound();

  const supplier = await db.query.suppliers.findFirst({
    where: and(eq(suppliers.accessToken, token), eq(suppliers.active, true)),
    columns: { id: true, name: true },
  });
  if (!supplier) {
    await recordAttempt(key, "supplier_portal.bad_token");
    notFound();
  }

  const [productList, submissions] = await Promise.all([
    db.query.products.findMany({
      where: eq(products.active, true),
      orderBy: asc(products.sort),
      columns: { id: true, name: true, tierLabel: true },
    }),
    listSupplierSubmissions(db, supplier.id),
  ]);
  const productName = new Map(productList.map((p) => [p.id, p.name]));

  return (
    <main className="mx-auto max-w-2xl px-4 py-8 sm:py-12">
      <Card>
        <CardHeader className="text-center">
          <CardTitle className="font-display text-2xl">Add accounts</CardTitle>
          <p className="text-sm text-muted-foreground">
            {supplier.name}. Add one account or several at once. Each one is checked before it goes on sale.
          </p>
        </CardHeader>
        <CardContent className="space-y-8">
          <SupplierBatchForm
            token={token}
            products={productList.map((p) => ({ id: p.id, label: `${p.name} (${p.tierLabel})` }))}
          />

          <section className="space-y-3 border-t border-border/60 pt-6">
            <h2 className="text-center text-xs uppercase tracking-wider text-muted-foreground">
              Your submissions
            </h2>
            {submissions.length === 0 ? (
              <p className="text-center text-sm text-muted-foreground">Nothing submitted yet.</p>
            ) : (
              <ul className="space-y-2">
                {submissions.map((s) => (
                  <li
                    key={s.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono">{s.hint ?? "•••"}</p>
                      <p className="text-xs text-muted-foreground">
                        {productName.get(s.productId) ?? "Account"} · {formatDate(s.createdAt)}
                      </p>
                    </div>
                    <Badge variant="outline" className="shrink-0">
                      {s.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </CardContent>
      </Card>
    </main>
  );
}
