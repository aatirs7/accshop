import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { and, desc, eq, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { cardFailureReasons, isHeld } from "@/lib/orders/card-fallback";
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
import { OrdersTabs } from "@/components/crm/section-tabs";

export default async function AdminFailedOrdersPage() {
  await requireAdminPage();
  // Checkout rows are created the moment someone starts paying, before the
  // payment is confirmed, so this is whoever never finished paying.
  const failedOrders = await db.query.orders.findMany({
    where: or(
      eq(orders.paymentStatus, "cancelled"),
      and(eq(orders.paymentStatus, "pending"), eq(orders.paymentMethod, "stripe")),
      isHeld,
    ),
    with: { user: true, product: true },
    orderBy: desc(orders.createdAt),
    limit: 200,
  });
  const reasons = await cardFailureReasons(failedOrders.map((o) => o.id));

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/orders", label: "orders" }}
        marker="failed checkouts"
        title="Failed / incomplete checkouts"
        description="Checkouts that did not end in a payment. Some buyers stopped, and for some the card page did not open. The reason is shown when it was saved. No money was collected on these."
      />
      <OrdersTabs />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            All ({failedOrders.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {failedOrders.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing here — every checkout has either paid or is still in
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
                      <Badge variant="outline" data-stage={pipelineStage(o).key}>{pipelineStage(o).label}</Badge>
                      {(reasons.has(o.id) || (o.paymentMethod === "blitz" && !o.blitzOrderId)) && (
                        <span className="mt-1 block max-w-64 text-xs whitespace-normal text-muted-foreground">
                          Card page did not open. {reasons.get(o.id) ?? "No reason was saved."}
                        </span>
                      )}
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
