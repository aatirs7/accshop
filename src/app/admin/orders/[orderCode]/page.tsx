import { cardFailureReasons } from "@/lib/orders/card-fallback";
import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { deliverables as deliverablesTable, orders, suppliers } from "@/lib/db/schema";
import { dueAt, orderWindow, windowText } from "@/lib/delivery-window";
import { formatDate, formatMoney } from "@/lib/format";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import {
  nextFulfillmentStatus,
  pipelineStage,
  shopDateString,
  shopToday,
  warrantyState,
} from "@/lib/orders/status";
import { FulfilledDateForm } from "@/components/admin/fulfilled-date-form";
import {
  markManualPaid,
  markOrderDelivered,
  unlockReveal,
} from "@/actions/admin/orders";
import { revokeCredentials } from "@/actions/admin/credentials";
import { checkBlitzPayment } from "@/actions/admin/payments";
import {
  deleteSiteOrder,
  moveOrderToBulk,
  updateSiteOrder,
} from "@/actions/admin/order-edits";
import { OrderManage } from "@/components/admin/order-manage";
import { SlotControls } from "@/components/admin/account-slot";
import { ProfitCard } from "@/components/admin/profit-card";
import { SaleSourceCard } from "@/components/admin/sale-source-card";
import { retailOrderFinance } from "@/lib/finance/reports";
import {
  accountWarranty,
  availableStockOptions,
  perAccountWarranty,
  slotsForDeliverables,
} from "@/lib/inventory/slots";
import { assignedLabel, stockOptionLabels, warrantyText } from "@/lib/inventory/slot-view";
import {
  ActionButton,
  PromptActionButton,
} from "@/components/admin/action-button";
import {
  AdminNotes,
  AdvanceStageButton,
  AssignSupplierForm,
  AttachCredentialsForm,
} from "@/components/admin/order-workbench";
import { AccountDeliveryCard } from "@/components/admin/account-delivery-card";
import { deliverCard } from "@/lib/account-delivery/admin-view";
import { deliveryEmailsOn } from "@/lib/account-delivery/config";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StageBadge } from "@/components/dashboard/status-badges";

const STAGE_LABELS = {
  credentials_ready: "Credentials ready",
  delivered: "Delivered",
} as const;

const shopTime = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ orderCode: string }>;
}) {
  await requireAdminPage();
  const { orderCode } = await params;
  const order = await db.query.orders.findFirst({
    where: eq(orders.orderCode, orderCode.toUpperCase()),
    with: { user: true, product: true, partner: true },
  });
  if (!order) notFound();

  const [items, supplierList] = await Promise.all([
    db.query.deliverables.findMany({
      where: eq(deliverablesTable.orderId, order.id),
      with: { credential: true, supplier: true },
      orderBy: asc(deliverablesTable.createdAt),
    }),
    db.query.suppliers.findMany({
      where: eq(suppliers.active, true),
      orderBy: asc(suppliers.name),
    }),
  ]);

  const [slotMap, stockRows] = await Promise.all([
    slotsForDeliverables(db, items.map((d) => d.id)),
    order.paymentStatus === "paid" ? availableStockOptions(db) : Promise.resolve([]),
  ]);
  const stockOptions = stockOptionLabels(stockRows);
  const cardClosed =
    order.paymentMethod === "blitz" && !order.blitzOrderId && order.paymentStatus !== "paid"
      ? ((await cardFailureReasons([order.id])).get(order.id) ?? "No reason was saved.")
      : null;
  const perAccount = perAccountWarranty(order.createdAt);
  // Actual-cost profit for orders from release 2 on (test and demo buyers are left out).
  const finance = perAccount ? (await retailOrderFinance(db, [order.id])).get(order.id) ?? null : null;

  // Only while account delivery emails are on. Off, this page is as it always was.
  const delivery =
    order.paymentStatus === "paid" && order.source !== "partner" && (await deliveryEmailsOn(db))
      ? await deliverCard(db, { ...order, email: order.user.email, product: order.product.name })
      : null;

  // Cost = per-account override where set, else the product's cost basis.
  const costCents =
    items.length > 0
      ? items.reduce((s, d) => s + (d.costCents ?? order.product.costCents), 0)
      : order.quantity * order.product.costCents;
  const next = nextFulfillmentStatus(order.fulfillmentStatus);
  const due = order.paymentStatus === "paid" ? dueAt(order) : null;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/orders"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← All orders
        </Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-lg tracking-[0.1em] text-brand-gold">
              {order.orderCode}
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight">
              {order.quantity}× {order.product.name}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              <Link
                href={`/admin/customers/${order.userId}`}
                className="underline hover:text-foreground"
              >
                {order.user.email}
              </Link>{" "}
              · placed {formatDate(order.createdAt)} ·{" "}
              {paymentMethodLabel(order.paymentMethod)}
              {order.partner && (
                <>
                  {" "}
                  · partner:{" "}
                  <Link
                    href={`/admin/partners/${order.partner.id}`}
                    className="underline"
                  >
                    {order.partner.businessName}
                  </Link>{" "}
                  ({order.source})
                </>
              )}
            </p>
          </div>
          <StageBadge order={order} />
        </div>
      </div>

      {/* Money summary */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Revenue
            </p>
            <p className="mt-1 font-display text-2xl">
              {formatMoney(order.totalCents)}
            </p>
            <p className="text-xs text-muted-foreground">
              {order.quantity} × {formatMoney(order.unitPriceCents)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Cost
            </p>
            <p className="mt-1 font-display text-2xl">
              {formatMoney(costCents)}
            </p>
            <p className="text-xs text-muted-foreground">
              {formatMoney(order.product.costCents)}/account
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Margin
            </p>
            <p className="mt-1 font-display text-2xl text-brand-gold">
              {formatMoney(order.totalCents - costCents)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Payment / stage actions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Actions</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          {due && !order.deliveredAt && (
            <p className={`w-full text-sm ${due <= new Date() ? "text-destructive" : "text-muted-foreground"}`}>
              {due <= new Date() ? "Late. " : ""}The buyer was told {windowText(orderWindow(order)!)}, so this is due by {shopTime(due)}.
            </p>
          )}
          {cardClosed && (
            <p className="w-full text-sm text-muted-foreground">
              The card page did not open for this order, so nothing was paid. {cardClosed}
            </p>
          )}
          {order.paymentMethod === "blitz" && order.blitzOrderId && order.paymentStatus !== "paid" && (
            <>
              <p className="w-full text-sm text-muted-foreground">
                Card order. It marks itself paid when Blitz confirms the payment, usually within a minute or two.
              </p>
              <ActionButton action={checkBlitzPayment.bind(null, order.orderCode)} variant="default" successText="Paid">
                Check payment now
              </ActionButton>
            </>
          )}
          {order.paymentStatus === "pending" && order.paymentMethod !== "blitz" && (
            <>
              <p className="w-full text-sm text-muted-foreground">
                Confirm this once the money has landed in your{" "}
                {paymentMethodLabel(order.paymentMethod)} account.
              </p>
              <PromptActionButton
                action={markManualPaid.bind(null, order.id)}
                promptText={`Payment reference for ${order.orderCode} (optional):`}
                variant="default"
                successText="Marked paid"
                allowEmpty
              >
                Mark paid manually, {formatMoney(order.totalCents)}
              </PromptActionButton>
            </>
          )}
          {order.paymentStatus === "paid" && next && next !== "credentials_ready" && (
            <AdvanceStageButton
              orderId={order.id}
              to={next}
              label={STAGE_LABELS[next as keyof typeof STAGE_LABELS] ?? next}
            />
          )}
          {order.paymentStatus === "paid" &&
            order.fulfillmentStatus !== "delivered" && (
              <ActionButton
                action={markOrderDelivered.bind(null, order.id)}
                variant="default"
                confirmText="Mark this order delivered? Do this once you've emailed the customer their account. It starts the 14-day warranty and shows as fulfilled to any referring affiliate/coach."
                successText="Marked delivered"
              >
                Mark delivered (I emailed the account)
              </ActionButton>
            )}
          {order.paymentStatus === "paid" && !next && (
            <p className="text-sm text-muted-foreground">
              Order fully delivered
              {order.deliveredAt ? ` on ${formatDate(order.deliveredAt)}` : ""}.
            </p>
          )}
          {order.paymentStatus === "paid" && perAccount && order.deliveredAt && (
            <p className="text-sm text-muted-foreground">
              Each account on this order keeps its own delivery date and 14-day warranty. To correct a date, change it on that account below.
            </p>
          )}
          {order.paymentStatus === "paid" && perAccount && !order.deliveredAt && (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">
                Already sent them? Pick the day you did. This marks the accounts not delivered yet on that day; dates already set on an account stay as they are.
              </p>
              <FulfilledDateForm
                orderId={order.id}
                defaultDay={shopToday()}
                minDay={shopDateString(order.paidAt ?? order.createdAt)}
                maxDay={shopToday()}
                label="Mark remaining accounts fulfilled"
                variant="outline"
              />
            </div>
          )}
          {order.paymentStatus === "paid" && !perAccount && (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">
                {order.deliveredAt
                  ? (() => {
                      const w = warrantyState(order.deliveredAt);
                      return w.status === "active"
                        ? `Warranty ends ${formatDate(w.expiresAt)} (${w.daysLeft} ${w.daysLeft === 1 ? "day" : "days"} left). Wrong date? Change it here.`
                        : w.status === "expired"
                          ? `Warranty ended ${formatDate(w.expiredAt)}. Wrong date? Change it here.`
                          : "";
                    })()
                  : "Already sent it? Pick the day you did. The 14-day warranty runs from that day."}
              </p>
              <FulfilledDateForm
                orderId={order.id}
                defaultDay={order.deliveredAt ? shopDateString(order.deliveredAt) : shopToday()}
                minDay={shopDateString(order.paidAt ?? order.createdAt)}
                maxDay={shopToday()}
                label={order.deliveredAt ? "Change fulfilled date" : "Mark fulfilled on this date"}
                variant="outline"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {finance && <ProfitCard profit={finance.profit} />}

      <SaleSourceCard sale={{ kind: "order", id: order.id }} />

      {delivery && (
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">Deliver to the buyer</CardTitle>
          </CardHeader>
          <CardContent>
            <AccountDeliveryCard {...delivery} />
          </CardContent>
        </Card>
      )}

      {/* Deliverables workbench */}
      {order.paymentStatus === "paid" && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Accounts ({items.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {items.map((d, idx) => (
              <div
                key={d.id}
                className="rounded-lg border border-border/60 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    Account {idx + 1}
                    {d.replacesDeliverableId && (
                      <span className="ml-2 text-xs text-brand-warning">
                        warranty replacement
                      </span>
                    )}
                  </p>
                  <Badge variant="outline" className="capitalize">
                    {d.status}
                  </Badge>
                </div>

                <div className="mt-4 space-y-4">
                  <AssignSupplierForm
                    deliverableId={d.id}
                    suppliers={supplierList.map((s) => ({
                      id: s.id,
                      name: s.name,
                      defaultCostCents: s.defaultCostCents,
                    }))}
                    currentSupplierId={d.supplierId}
                    currentCostCents={d.costCents}
                  />
                  {d.supplier && (
                    <p className="text-xs text-muted-foreground">
                      Sourced from {d.supplier.name}
                      {d.costCents != null && ` for ${formatMoney(d.costCents)}`}
                    </p>
                  )}

                  {d.status === "replaced" ? (
                    <p className="text-center text-xs text-muted-foreground">
                      Replaced. Its one replacement is listed on this order.
                    </p>
                  ) : (
                    (() => {
                      const slot = slotMap.get(d.id);
                      const original = d.replacesDeliverableId
                        ? items.find((x) => x.id === d.replacesDeliverableId)
                        : undefined;
                      const hasReplacement = items.some((x) => x.replacesDeliverableId === d.id);
                      return (
                        <SlotControls
                          slotRef={`d:${d.id}`}
                          assigned={
                            slot?.stockAccountId
                              ? { label: assignedLabel(slot), href: `/admin/inventory/${slot.stockAccountId}` }
                              : null
                          }
                          deliveredDay={d.deliveredAt ? shopDateString(d.deliveredAt) : null}
                          deliveredLabel={d.deliveredAt ? formatDate(d.deliveredAt) : null}
                          minDay={shopDateString(order.paidAt ?? order.createdAt)}
                          maxDay={shopToday()}
                          warrantyText={warrantyText(
                            accountWarranty({
                              perAccount,
                              kind: "retail",
                              deliveredAt: d.deliveredAt,
                              originalDeliveredAt: original?.deliveredAt ?? null,
                              isReplacement: Boolean(d.replacesDeliverableId),
                              orderDeliveredAt: order.deliveredAt,
                            }),
                          )}
                          canAssign={!d.deliveredAt}
                          canReplace={d.status === "delivered" && !d.replacesDeliverableId && !hasReplacement}
                          replaceBlockedText={
                            d.replacesDeliverableId
                              ? "This is the replacement. One replacement per account."
                              : null
                          }
                          isReplacement={Boolean(d.replacesDeliverableId)}
                          options={stockOptions}
                        />
                      );
                    })()
                  )}

                  {!d.credential && d.status !== "replaced" && (
                    <AttachCredentialsForm deliverableId={d.id} />
                  )}
                  {d.credential && (
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span
                        className={
                          d.credential.revoked
                            ? "text-destructive"
                            : "text-brand-success"
                        }
                      >
                        {d.credential.revoked
                          ? "Credentials revoked"
                          : `Credentials attached (${d.credential.fingerprint ?? "•••"})`}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {d.credential.revealLocked
                          ? `Viewed by customer${d.credential.firstRevealedAt ? ` ${formatDate(d.credential.firstRevealedAt)}` : ""} · ${d.credential.revealCount}×`
                          : "Not yet viewed"}
                      </span>
                      {d.credential.revealLocked && !d.credential.revoked && (
                        <ActionButton
                          action={unlockReveal.bind(null, d.credential.id)}
                          confirmText="Re-enable a one-time reveal for this customer? Do this only after verifying their identity."
                          successText="Reveal unlocked"
                        >
                          Unlock re-reveal
                        </ActionButton>
                      )}
                      {!d.credential.revoked && (
                        <ActionButton
                          action={revokeCredentials.bind(null, d.credential.id)}
                          variant="destructive"
                          confirmText="Revoke these credentials? The customer will no longer be able to view them."
                          successText="Revoked"
                        >
                          Revoke
                        </ActionButton>
                      )}
                      {d.credential.revoked && d.status !== "replaced" && (
                        <AttachCredentialsForm deliverableId={d.id} />
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {(order.paymentStatus === "paid" || order.paymentStatus === "refunded") && (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Manage order</CardTitle>
          <p className="text-sm text-muted-foreground">
            Fix the numbers, delete it, or move it into your bulk orders if it
            was really a bulk sale.
          </p>
        </CardHeader>
        <CardContent>
          <OrderManage
            orderCode={order.orderCode}
            quantity={order.quantity}
            totalCents={order.totalCents}
            paidOn={
              order.paymentStatus === "paid"
                ? shopDateString(order.paidAt ?? order.createdAt)
                : null
            }
            maxDay={shopToday()}
            bulkDraft={{
              id: order.id,
              coachName: order.user.name?.trim() || order.user.email,
              accounts: order.quantity,
              soldOn: shopDateString(order.paidAt ?? order.createdAt),
              revenueCents: order.totalCents,
              profitCents: order.totalCents - costCents,
              notes: `Moved from site order ${order.orderCode}`,
            }}
            update={updateSiteOrder.bind(null, order.id)}
            remove={deleteSiteOrder.bind(null, order.id)}
            moveToBulk={moveOrderToBulk.bind(null, order.id)}
          />
        </CardContent>
      </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Internal notes</CardTitle>
        </CardHeader>
        <CardContent>
          <AdminNotes orderId={order.id} initial={order.adminNotes ?? ""} />
        </CardContent>
      </Card>
    </div>
  );
}
