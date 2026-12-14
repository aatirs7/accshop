import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { topCustomers } from "@/lib/db/queries/reporting";
import { formatMoney } from "@/lib/format";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/crm/page-header";

export default async function AdminCustomersPage() {
  await requireAdminPage();
  const customers = await topCustomers(200);

  return (
    <div className="space-y-6">
      <PageHeader marker="customers" title="Customers" description={<>Everyone with at least one paid order, ranked by lifetime value.</>} />
      <Card>
        <CardContent className="pt-6">
          {customers.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground">
              No paying customers yet. Test orders are not counted here.
            </p>
          ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
                <TableHead className="text-right">Lifetime value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map((c) => (
                <TableRow key={c.userId}>
                  <TableCell>
                    <Link
                      href={`/admin/customers/${c.userId}`}
                      className="font-medium hover:underline"
                    >
                      {c.name ?? c.email}
                    </Link>
                    {c.name && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {c.email}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="capitalize">{c.role}</TableCell>
                  <TableCell className="text-right">{Number(c.orderCount)}</TableCell>
                  <TableCell className="text-right">{Number(c.accountsBought)}</TableCell>
                  <TableCell className="text-right font-medium text-brand-gold">
                    {formatMoney(Number(c.ltvCents))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
