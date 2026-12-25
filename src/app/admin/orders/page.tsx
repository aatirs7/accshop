import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { and, asc, count, desc, eq, inArray, ne, notInArray, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { demoUserIds } from "@/lib/db/queries/demo-exclusion";
import { formatDate, formatMoney } from "@/lib/format";
import {
  pipelineStage,
  shopDateString,
  shopToday,
  warrantyState,
} from "@/lib/orders/status";
import { FulfilledDateForm } from "@/components/admin/fulfilled-date-form";
import { markManualPaid, removeUnpaidOrder, resendPaymentInstructions } from "@/actions/admin/orders";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import { ActionButton, PromptActionButton } from "@/components/admin/action-button";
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
import { isHeld } from "@/lib/orders/card-fallback";
import { AllOrders } from "./all-orders";

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage();
  const params = await searchParams;
  if (params.view !== "queue") return <AllOrders params={params} />;
  return <SiteOrderQueue />;
}

/** The site order workbench, unchanged: confirm app payments, mark fulfilled, paid orders. */
async function SiteOrderQueue() {
  const demoIds = await demoUserIds();
  const notDemo = demoIds.length ? notInArray(orders.userId, demoIds) : undefined;

  const [paymentQueue, fulfillmentQueue, paidOrders, [{ value: failedCount }]] = await Promise.all([
    db.query.orders.findMany({
      where: and(
        inArray(orders.paymentMethod, ["zelle", "paypal", "venmo", "cashapp"]),
        eq(orders.paymentStatus, "pending"),
        notDemo,
      ),
      with: { user: true, product: true },
      orderBy: desc(orders.createdAt),
    }),
    // Paid but not marked delivered yet, oldest first so nothing waits long.
    db.query.orders.findMany({
      where: and(
        eq(orders.paymentStatus, "paid"),
        ne(orders.fulfillmentStatus, "delivered"),
        notDemo,
      ),
      with: { user: true, product: true },
      orderBy: asc(orders.createdAt),
    }),
    // Only customers who actually paid — abandoned/cancelled checkouts live
    // on the separate "failed" page instead of cluttering this list.
    db.query.orders.findMany({
      where: and(inArray(orders.paymentStatus, ["paid", "refunded"]), notDemo),
      with: { user: true, product: true },
      orderBy: desc(orders.createdAt),
      limit: 100,
    }),
    db
      .select({ value: count() })
      .from(orders)
      .where(
        and(
          or(
            eq(orders.paymentStatus, "cancelled"),
            and(
              eq(orders.paymentStatus, "pending"),
              eq(orders.paymentMethod, "stripe"),
            ),
            isHeld,
          ),
          notDemo,
        ),
      ),
  ]);

  const today = shopToday();

  return (
    <div className="space-y-8">
      <PageHeader marker="orders" title="Orders" description={<>Site orders: confirm app payments and mark accounts delivered.</>}
        action={
          <Link href="/admin/account-delivery" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            Account delivery emails: preview and switch
          </Link>
        }
      />
      <OrdersTabs />

      {paymentQueue.length > 0 && (
        <Card className="border-brand-warning/40">
          <CardHeader>
            <CardTitle className="text-base text-brand-warning">
              Awaiting payment ({paymentQueue.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code (note)</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Paying by</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Placed</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paymentQueue.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="font-mono text-brand-gold">
                      {o.orderCode}
                    </TableCell>
                    <TableCell>{o.user.email}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {paymentMethodLabel(o.paymentMethod)}
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {formatMoney(o.totalCents)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(o.createdAt)}
                    </TableCell>
                    <TableCell className="space-x-2 text-right">
                      <PromptActionButton
                        action={markManualPaid.bind(null, o.id)}
                        promptText={`${paymentMethodLabel(o.paymentMethod)} reference / confirmation number for ${o.orderCode} (${formatMoney(o.totalCents)}):`}
                        variant="default"
                        successText="Marked paid, fulfillment started"
                        allowEmpty
                      >
                        Mark paid
                      </PromptActionButton>
                      <ActionButton
                        action={resendPaymentInstructions.bind(null, o.id)}
                        successText="Instructions re-sent"
                      >
                        Re-send
                      </ActionButton>
                      <ActionButton
                        action={removeUnpaidOrder.bind(null, o.id)}
                        variant="ghost"
                        confirmText={`Remove ${o.orderCode} (${o.user.email}, ${formatMoney(o.totalCents)}) from Awaiting payment? It moves to Failed / incomplete checkouts.`}
                        successText="Removed"
                      >
                        Remove
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {fulfillmentQueue.length > 0 && (
        <Card className="border-brand-gold/40">
          <CardHeader>
            <CardTitle className="text-base text-brand-gold">
              Awaiting fulfillment ({fulfillmentQueue.length})
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Paid, not marked delivered yet. Pick the day you sent the account
              and tap Mark fulfilled. The 14-day warranty runs from that day.
            </p>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead className="text-right">Fulfilled on</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {fulfillmentQueue.map((o) => {
                  const paidOn = o.paidAt ?? o.createdAt;
                  return (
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
                      <TableCell className="text-muted-foreground">
                        {formatDate(paidOn)}
                      </TableCell>
                      <TableCell className="text-right">
                        <FulfilledDateForm
                          orderId={o.id}
                          defaultDay={today}
                          minDay={shopDateString(paidOn)}
                          maxDay={today}
                          label="Mark fulfilled"
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="text-base">Paid orders</CardTitle>
          <Link
            href="/admin/orders/failed"
            className="text-sm text-muted-foreground hover:text-foreground hover:underline"
          >
            Failed / incomplete checkouts ({failedCount})
          </Link>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Amount paid</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Warranty</TableHead>
                <TableHead>Placed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paidOrders.map((o) => (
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
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    <WarrantyCell
                      deliveredAt={o.paymentStatus === "paid" ? o.deliveredAt : null}
                    />
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDate(o.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

/** Fulfilled date, when the 14-day warranty ends, and days left. */
function WarrantyCell({ deliveredAt }: { deliveredAt: Date | null }) {
  const w = warrantyState(deliveredAt);
  if (w.status === "not_started" || !deliveredAt) return <span>Not fulfilled</span>;
  if (w.status === "active") {
    return (
      <span>
        <span className="text-foreground">Ends {formatDate(w.expiresAt)}</span>
        {" · "}
        {w.daysLeft} {w.daysLeft === 1 ? "day" : "days"} left
        <span className="block text-xs">Fulfilled {formatDate(deliveredAt)}</span>
      </span>
    );
  }
  return (
    <span>
      Expired {formatDate(w.expiredAt)}
      <span className="block text-xs">Fulfilled {formatDate(deliveredAt)}</span>
    </span>
  );
}
