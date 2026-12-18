import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { asc } from "drizzle-orm";
import { db } from "@/lib/db";
import { suppliers } from "@/lib/db/schema";
import { supplierFinance } from "@/lib/finance/reports";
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
  // Account cost counts every order kind (site, manual, bulk), leaves out
  // test and demo buyers, and is the cost of stock used, not cash paid.
  // Cash paid is recorded on Purchasing and shown on Supplier finance.
  const [supplierRows, stats] = await Promise.all([
    db.query.suppliers.findMany({ orderBy: asc(suppliers.name) }),
    supplierFinance(db),
  ]);
  const bySupplier = new Map(stats.map((s) => [s.supplierId, s]));

  return (
    <div className="space-y-6">
      <PageHeader marker="suppliers" title="Suppliers" description="Who fulfilled what, at what cost. Account cost is stock used on orders, not money paid; cash paid is on Supplier finance." action={
          <>
            <SupplierForm />
            <Link href="/admin/purchasing" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">
              Purchasing
            </Link>
            <Link href="/admin/purchasing/finance" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">
              Supplier finance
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
                <TableHead className="text-right">Accounts used</TableHead>
                <TableHead className="text-right">Avg cost</TableHead>
                <TableHead className="text-right">Account cost on orders</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {supplierRows.map((s) => {
                const st = bySupplier.get(s.id);
                const fulfilled = st ? st.accountsUsed : 0;
                const avgCostLabel =
                  st && fulfilled > 0
                    ? formatMoney(Math.round(st.assignedCostCents / fulfilled))
                    : s.defaultCostCents
                      ? `${formatMoney(s.defaultCostCents)} (default)`
                      : "-";
                const totalPaidLabel = st && fulfilled > 0 ? formatMoney(st.assignedCostCents) : "-";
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
