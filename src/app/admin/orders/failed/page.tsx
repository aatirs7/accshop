import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { and, desc, eq, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { pipelineStage } from "@/lib/orders/status";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/crm/page-header";
import { ActionButton } from "@/components/admin/action-button";
import { restoreSiteOrder } from "@/actions/admin/order-edits";

export default async function AdminFailedOrdersPage() {
  await requireAdminPage();
  // Checkout rows are created the moment someone starts paying, before the
  // payment is confirmed, so this is whoever never finished paying.
  const [failedOrders, removedOrders] = await Promise.all([
    db.query.orders.findMany({
      where: or(
        and(eq(orders.paymentStatus, "cancelled"), isNull(orders.paidAt)),
        and(eq(orders.paymentStatus, "pending"), eq(orders.paymentMethod, "stripe")),
      ),
      with: { user: true, product: true },
      orderBy: desc(orders.createdAt),
      limit: 200,
    }),
    // Paid orders you deleted or moved into bulk orders: kept here, not
    // counted anywhere, and restorable.
    db.query.orders.findMany({
      where: and(eq(orders.paymentStatus, "cancelled"), isNotNull(orders.paidAt)),
      with: { user: true, product: true },
      orderBy: desc(orders.paidAt),
      limit: 200,
    }),
  ]);

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/orders", label: "orders" }}
        marker="failed checkouts"
        title="Failed / incomplete checkouts"
        description="Started checkout but never sent the payment, or it was never confirmed. Orders you deleted are kept here too."
      />

      {removedOrders.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Removed orders ({removedOrders.length})
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Paid orders you deleted or moved into bulk orders. They don&apos;t
              count in revenue or profit. Restore one to put it back.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {removedOrders.map((o) => (
              <div
                key={o.id}
                className="flex flex-col items-center gap-2 rounded-lg border p-3 text-center text-sm sm:flex-row sm:justify-between sm:text-left"
              >
                <div className="min-w-0">
                  <Link
                    href={`/admin/orders/${o.orderCode}`}
                    className="font-mono text-brand-gold hover:underline"
                  >
                    {o.orderCode}
                  </Link>
                  <p className="break-all text-muted-foreground">
                    {o.user.email}
                  </p>
                  <p className="text-muted-foreground">
                    {o.quantity}× {o.product.tierLabel} · {formatMoney(o.totalCents)} · paid{" "}
                    {formatDate(o.paidAt ?? o.createdAt)}
                  </p>
                </div>
                <ActionButton
                  action={restoreSiteOrder.bind(null, o.id)}
                  confirmText={`Restore ${o.orderCode}? It goes back on your orders and counts in revenue again.`}
                  successText="Order restored"
                >
                  Restore
                </ActionButton>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Failed checkouts ({failedOrders.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {failedOrders.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing here. Every checkout has either paid or is still in
              progress.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Attempted</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Placed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {failedOrders.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>
                      <Link
                        href={`/admin/orders/${o.orderCode}`}
                        className="font-mono text-brand-gold hover:underline"
                      >
                        {o.orderCode}
                      </Link>
                    </TableCell>
                    <TableCell>{o.user.email}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {o.quantity}× {o.product.tierLabel}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatMoney(o.totalCents)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{pipelineStage(o).label}</Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(o.createdAt)}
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
