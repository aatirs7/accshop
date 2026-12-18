import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { products, stockAccounts, suppliers } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";
import { contactHash, usernameHash } from "@/lib/inventory/intake";
import { availableStock } from "@/lib/inventory/store";
import { STATUS_LABEL } from "@/lib/inventory/shared";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/crm/page-header";
import { LowStockBanner } from "@/components/admin/low-stock-banner";
import { lowStock } from "@/lib/finance/reports";

const PAGE_SIZE = 25;

const STATUS_FILTERS = {
  review: { label: "Needs review", values: ["pending", "legacy_unverified"] },
  pending: { label: "Pending verification", values: ["pending"] },
  legacy_unverified: { label: "Legacy, unverified", values: ["legacy_unverified"] },
  approved: { label: "Approved", values: ["approved"] },
  rejected: { label: "Rejected", values: ["rejected"] },
} as const;
type StatusFilter = keyof typeof STATUS_FILTERS;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

export default async function AdminInventoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage();
  const sp = await searchParams;
  const q = one(sp.q).slice(0, 200);
  const status = one(sp.status) as StatusFilter | "";
  const supplierId = one(sp.supplier);
  const flaggedOnly = one(sp.flagged) === "1";
  const page = Math.max(1, Number.parseInt(one(sp.page) || "1", 10) || 1);

  const where: SQL[] = [];
  if (status && status in STATUS_FILTERS) {
    where.push(inArray(stockAccounts.reviewStatus, [...STATUS_FILTERS[status].values]));
  }
  if (supplierId) where.push(eq(stockAccounts.supplierId, supplierId));
  if (flaggedOnly) where.push(eq(stockAccounts.flagged, true));
  if (q) {
    // Values are encrypted, so a typed username, email or phone is matched
    // through its fingerprint; supplier name, hint and ids match as text.
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    where.push(
      or(
        eq(stockAccounts.usernameHash, usernameHash(q)),
        eq(stockAccounts.contactHash, contactHash(q)),
        ilike(suppliers.name, like),
        ilike(stockAccounts.fingerprint, like),
        eq(stockAccounts.id, q),
        eq(stockAccounts.batchId, q),
      )!,
    );
  }
  const filter = where.length ? and(...where) : undefined;

  const [productList, supplierList, available, reviewCounts, [{ total }], rows] = await Promise.all([
    db.query.products.findMany({ orderBy: asc(products.sort), columns: { id: true, name: true } }),
    db.query.suppliers.findMany({ orderBy: asc(suppliers.name), columns: { id: true, name: true } }),
    db
      .select({ productId: stockAccounts.productId, n: count() })
      .from(stockAccounts)
      .where(availableStock)
      .groupBy(stockAccounts.productId),
    db
      .select({ status: stockAccounts.reviewStatus, n: count() })
      .from(stockAccounts)
      .where(eq(stockAccounts.used, false))
      .groupBy(stockAccounts.reviewStatus),
    db
      .select({ total: count() })
      .from(stockAccounts)
      .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
      .where(filter),
    db
      .select({
        id: stockAccounts.id,
        hint: stockAccounts.fingerprint,
        reviewStatus: stockAccounts.reviewStatus,
        used: stockAccounts.used,
        flagged: stockAccounts.flagged,
        createdAt: stockAccounts.createdAt,
        supplierName: suppliers.name,
        productName: products.name,
      })
      .from(stockAccounts)
      .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
      .innerJoin(products, eq(products.id, stockAccounts.productId))
      .where(filter)
      .orderBy(desc(stockAccounts.createdAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);

  const availableBy = new Map(available.map((a) => [a.productId, Number(a.n)]));
  const reviewBy = new Map(reviewCounts.map((r) => [r.status, Number(r.n)]));
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
  const href = (patch: Record<string, string | null>) => {
    const params = new URLSearchParams();
    const base: Record<string, string> = { q, status, supplier: supplierId, flagged: flaggedOnly ? "1" : "", page: String(page) };
    for (const [k, v] of Object.entries({ ...base, ...patch })) if (v && !(k === "page" && v === "1")) params.set(k, v);
    const s = params.toString();
    return `/admin/inventory${s ? `?${s}` : ""}`;
  };

  const tiles: { label: string; value: number; link: string }[] = [
    ...productList.map((p) => ({ label: `${p.name} ready`, value: availableBy.get(p.id) ?? 0, link: href({ status: "approved", page: null }) })),
    { label: "Pending verification", value: reviewBy.get("pending") ?? 0, link: href({ status: "pending", page: null }) },
    { label: "Legacy, unverified", value: reviewBy.get("legacy_unverified") ?? 0, link: href({ status: "legacy_unverified", page: null }) },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        marker="inventory"
        title="Inventory"
        description={<>Accounts suppliers load in. Only approved accounts count as ready. Give a supplier their link from the Suppliers page.</>}
        action={
          <Link href="/admin/purchasing" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">
            Purchasing
          </Link>
        }
      />

      <LowStockBanner alerts={(await lowStock(db)).alerts} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tiles.map((t) => (
          <Link key={t.label} href={t.link} className="rounded-lg border border-border/60 p-4 text-center hover:border-primary/60">
            <p className="font-display text-2xl">{t.value}</p>
            <p className="text-xs text-muted-foreground">{t.label}</p>
          </Link>
        ))}
      </div>

      <Card>
        <CardContent className="pt-6">
          <form className="grid gap-3 sm:grid-cols-4" action="/admin/inventory">
            <Input name="q" defaultValue={q} placeholder="Username, email, phone, supplier" className="h-11 sm:col-span-4 sm:h-9" />
            <select name="status" defaultValue={status} className="h-11 rounded-md border border-input bg-transparent px-2 text-sm sm:h-9">
              <option value="" className="bg-card">Any status</option>
              {Object.entries(STATUS_FILTERS).map(([k, v]) => (
                <option key={k} value={k} className="bg-card">{v.label}</option>
              ))}
            </select>
            <select name="supplier" defaultValue={supplierId} className="h-11 rounded-md border border-input bg-transparent px-2 text-sm sm:h-9">
              <option value="" className="bg-card">Any supplier</option>
              {supplierList.map((s) => (
                <option key={s.id} value={s.id} className="bg-card">{s.name}</option>
              ))}
            </select>
            <label className="flex h-11 items-center justify-center gap-2 rounded-md border border-input px-2 text-sm sm:h-9">
              <input type="checkbox" name="flagged" value="1" defaultChecked={flaggedOnly} className="size-4" />
              Flagged only
            </label>
            <Button type="submit" className="h-11 sm:h-9">Filter</Button>
          </form>
        </CardContent>
      </Card>

      <p className="text-center text-xs text-muted-foreground">
        {Number(total)} {Number(total) === 1 ? "account" : "accounts"}
        {pages > 1 && ` · page ${page} of ${pages}`}
      </p>

      {rows.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">No accounts match.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Link
                href={`/admin/inventory/${r.id}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3 hover:border-primary/60"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm">{r.hint ?? "•••"}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.supplierName} · {r.productName} · {formatDate(r.createdAt)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge variant="outline">{r.used ? "Assigned" : STATUS_LABEL[r.reviewStatus]}</Badge>
                  {r.flagged && <Badge variant="destructive">Flagged</Badge>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          {page > 1 ? (
            <Link href={href({ page: String(page - 1) })} className="rounded-md border border-border/60 px-4 py-2 text-sm">Previous</Link>
          ) : null}
          {page < pages ? (
            <Link href={href({ page: String(page + 1) })} className="rounded-md border border-border/60 px-4 py-2 text-sm">Next</Link>
          ) : null}
        </div>
      )}
    </div>
  );
}
