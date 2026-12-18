import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { asc, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { deliverables, suppliers } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { env } from "@/lib/env";
import { SupplierForm, SupplierRow } from "@/components/admin/queue-actions";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/crm/page-header";

export default async function AdminSuppliersPage() {
  await requireAdminPage();
  const [supplierRows, stats] = await Promise.all([
    db.query.suppliers.findMany({ orderBy: asc(suppliers.name) }),
    db
      .select({
        supplierId: deliverables.supplierId,
        fulfilled: sql<number>`count(*)`,
        totalCostCents: sql<number>`coalesce(sum(${deliverables.costCents}), 0)`,
        avgCostCents: sql<number>`coalesce(avg(${deliverables.costCents}), 0)`,
      })
      .from(deliverables)
      .where(sql`${deliverables.supplierId} is not null`)
      .groupBy(deliverables.supplierId),
  ]);
  const bySupplier = new Map(stats.map((s) => [s.supplierId, s]));

  return (
    <div className="space-y-6">
      <PageHeader marker="suppliers" title="Suppliers" description="Who fulfilled what, at what cost." action={
          <>
            <SupplierForm />
            <Link href="/admin/purchasing" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">
              Purchasing
            </Link>
          </>
        }
      />
      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead className="text-right">Accounts fulfilled</TableHead>
                <TableHead className="text-right">Avg cost</TableHead>
                <TableHead className="text-right">Total paid</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {supplierRows.map((s) => {
                const st = bySupplier.get(s.id);
                const fulfilled = st ? Number(st.fulfilled) : 0;
                const avgCostLabel =
                  st && fulfilled > 0
                    ? formatMoney(Math.round(Number(st.avgCostCents)))
                    : s.defaultCostCents
                      ? `${formatMoney(s.defaultCostCents)} (default)`
                      : "-";
                const totalPaidLabel = st
                  ? formatMoney(Number(st.totalCostCents))
                  : "-";
                return (
                  <SupplierRow
                    key={s.id}
                    supplier={s}
                    fulfilled={fulfilled}
                    avgCostLabel={avgCostLabel}
                    totalPaidLabel={totalPaidLabel}
                    accessUrl={
                      s.accessToken ? `${env.APP_URL}/supplier/${s.accessToken}` : null
                    }
                  />
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
