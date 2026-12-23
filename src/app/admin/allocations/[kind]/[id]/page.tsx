import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { bulkSales, manualOrders } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { shopDateString, shopToday } from "@/lib/orders/status";
import {
  accountWarranty,
  availableStockOptions,
  perAccountWarranty,
  slotHistory,
  slotsForParent,
} from "@/lib/inventory/slots";
import { assignedLabel, stockOptionLabels, warrantyText } from "@/lib/inventory/slot-view";
import { RecipientForm, SetUpSlotsForm, SlotControls } from "@/components/admin/account-slot";
import { Card, CardContent } from "@/components/ui/card";
import { ProfitCard } from "@/components/admin/profit-card";
import { SaleSourceCard } from "@/components/admin/sale-source-card";
import { NEW_ORDERS_FROM, manualParent, manualTypedProfit, slotOrderFinance } from "@/lib/finance/reports";
import { PageHeader } from "@/components/crm/page-header";
import { env } from "@/lib/env";
import { ACCEPTABLE_REVIEW, REVIEW_TEXT, STATUS_LABEL, payPath, wholesaleDetail, type ReviewReason } from "@/lib/wholesale/store";
import { CopyLinkButton, WholesalePaymentActions } from "@/components/admin/wholesale";
import { Input } from "@/components/ui/input";

const EVENT_TEXT: Record<string, string> = {
  link_created: "Payment link created",
  checkout_attempt: "Another checkout was opened at Blitz",
  paid: "Paid",
  payment_review: "Sent to payment review",
  review_closed: "Review closed, payment not counted",
  expired: "Link expired",
  cancelled: "Link cancelled",
  delivered_before_payment: "Unit recorded as delivered before payment",
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

/**
 * Per-account slots for a manual or bulk order (release 2). Each slot can
 * take one approved stock account, a recipient, its own delivery date and
 * warranty, and one replacement. Nothing here sends anything.
 */
export default async function AllocationPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  await requireAdminPage();
  const { kind, id } = await params;
  if (kind !== "bulk" && kind !== "manual") notFound();

  let title: string;
  let meta: string;
  let createdAt: Date;
  let defaultCount: number;
  let typedProfitCents: number | null;
  let parent: Parameters<typeof slotOrderFinance>[2][number];
  if (kind === "bulk") {
    const [b] = await db.select().from(bulkSales).where(eq(bulkSales.id, id));
    if (!b) notFound();
    title = b.coachName;
    meta = `Bulk order · ${b.accounts} accounts · ${formatMoney(b.revenueCents)} · ${formatDate(b.soldAt)}`;
    createdAt = b.createdAt;
    defaultCount = b.accounts;
    typedProfitCents = b.profitCents;
    parent = { id, revenueCents: b.revenueCents, accounts: b.accounts, typedProfitCents: b.profitCents };
  } else {
    const [m] = await db.select().from(manualOrders).where(eq(manualOrders.id, id));
    if (!m) notFound();
    title = m.customerName;
    meta = `Manual order · ${formatMoney(m.amountCents)} · ${formatDate(m.soldAt)}`;
    createdAt = m.createdAt;
    defaultCount = m.accounts ?? 1;
    typedProfitCents = manualTypedProfit(m);
    parent = manualParent(m);
  }

  const [slots, stockRows, link] = await Promise.all([
    slotsForParent(db, kind, id),
    availableStockOptions(db),
    kind === "bulk" ? wholesaleDetail(db, id) : Promise.resolve(null),
  ]);
  const history = await slotHistory(db, slots.map((s) => s.id));
  const isNew = createdAt >= NEW_ORDERS_FROM;
  // A payment link order has no profit to show until it is paid.
  const notPaidLink = Boolean(link && link.status !== "paid");
  const profit =
    isNew && !notPaidLink ? (await slotOrderFinance(db, kind, [parent])).get(id) ?? null : null;
  const payUrl = link ? `${env.APP_URL}${payPath(link.token)}` : null;
  const heldNotDelivered = slots.filter((s) => s.stockAccountId && !s.deliveredAt).length;
  const options = stockOptionLabels(stockRows);
  const perAccount = perAccountWarranty(createdAt);
  const byId = new Map(slots.map((s) => [s.id, s]));
  const replacedIds = new Set(slots.map((s) => s.replacesSlotId).filter(Boolean));
  const originals = slots.filter((s) => !s.replacesSlotId).length;
  const delivered = slots.filter((s) => s.deliveredAt).length;
  const assignedCost = slots.reduce((sum, s) => sum + (s.unitCostCents ?? 0), 0);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        marker="accounts"
        back={{ href: "/admin", label: "Overview" }}
        title={title}
        meta={meta}
        description="Assign approved stock to each account, then record the day each one reached its recipient. The warranty runs per account from that day. Nothing is sent to anyone from here."
      />

      {link && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            <p className="text-center font-medium">
              Payment
              <span
                className={`ml-2 rounded border px-1.5 py-0.5 text-xs ${
                  link.status === "paid" && !link.reviewOpen ? "border-brand-success/50 text-brand-success" : "border-brand-warning/60 text-brand-warning"
                }`}
              >
                {STATUS_LABEL[link.status]}
              </span>
            </p>
            {link.reviewOpen && link.reviewReason && (
              <p className="rounded-md border border-brand-warning/60 p-3 text-center text-sm text-brand-warning">
                {REVIEW_TEXT[link.reviewReason as ReviewReason]}{" "}
                {ACCEPTABLE_REVIEW.includes(link.reviewReason as ReviewReason)
                  ? "Accept it to mark the order paid, or refund it in Blitz and close the review."
                  : "Refund it in Blitz, then close the review. Make a new link if the partner still wants the order."}
              </p>
            )}
            {notPaidLink && (
              <p className="text-center text-xs text-muted-foreground">
                Not counted in revenue, profit or sales until it is paid. You can hold stock for it now. No account can be marked delivered until it is paid, apart from a unit that was already handed over.
              </p>
            )}
            <Row label="Order">{link.orderCode}</Row>
            <Row label="Partner">{link.partnerName}</Row>
            <Row label="Product">
              {link.quantity} × {link.productName} at {formatMoney(link.unitPriceCents)}
            </Row>
            <Row label={`Amount (${link.currency})`}>
              <span className="font-display text-base">{formatMoney(link.totalCents)}</span>
            </Row>
            <Row label="Payment status">{STATUS_LABEL[link.status]}</Row>
            <Row label="Paid date">{link.paidAt ? formatDate(link.paidAt) : "Not paid"}</Row>
            <Row label="Provider reference">
              {link.attempts.length === 0
                ? "None"
                : link.attempts.map((a) => (
                    <span key={a.blitzOrderId} className="block font-mono text-xs">
                      {a.blitzOrderId} ({a.processor === "PAYPAL" ? "PayPal" : "Stripe"}
                      {a.outcome === "settled" ? ", paid this order" : a.outcome === "review" ? ", in review" : a.lastStatus ? `, ${a.lastStatus.toLowerCase()}` : ""})
                    </span>
                  ))}
            </Row>
            <Row label="Link open until">{formatDate(link.expiresAt)}</Row>
            {link.buyerEmail && <Row label="Buyer email">{link.buyerEmail}</Row>}
            <Row label="Last checked">{link.lastCheckedAt ? formatDate(link.lastCheckedAt) : "Not yet"}</Row>
            {payUrl && (
              <div className="space-y-2">
                <Input readOnly value={payUrl} className="text-center font-mono text-xs" aria-label="Payment link" />
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <CopyLinkButton url={payUrl} />
                </div>
                {link.status !== "unpaid" && (
                  <p className="text-center text-xs text-muted-foreground">This link can no longer be paid. It now only shows where the order stands.</p>
                )}
              </div>
            )}
            <WholesalePaymentActions
              bulkSaleId={id}
              canCheck
              canCancel={link.storedStatus === "unpaid" || link.storedStatus === "expired"}
              cancelNote={
                heldNotDelivered
                  ? `${heldNotDelivered} held ${heldNotDelivered === 1 ? "account goes" : "accounts go"} back to available stock. Accounts already delivered stay on this order.`
                  : "It can no longer be paid."
              }
              canAccept={link.storedStatus === "payment_review" && ACCEPTABLE_REVIEW.includes(link.reviewReason as ReviewReason)}
              canCloseReview={link.reviewOpen}
            />
            {link.events.length > 0 && (
              <ul className="space-y-0.5 text-center text-xs text-muted-foreground">
                {link.events.map((e, i) => (
                  <li key={i}>
                    {formatDate(e.createdAt)}: {EVENT_TEXT[e.type] ?? e.type}
                    {e.type === "paid" && e.amountCents != null ? `, ${formatMoney(e.amountCents)}` : ""}
                    {e.type === "delivered_before_payment" && e.detail && typeof e.detail === "object" && "reason" in e.detail
                      ? `, account ${String((e.detail as { position?: number }).position ?? "")}: ${String((e.detail as { reason?: string }).reason ?? "")}`
                      : ""}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="space-y-3 pt-6 text-center">
          <p className="text-sm text-muted-foreground">
            {slots.length
              ? `${originals} account slots · ${delivered} delivered · ${formatMoney(assignedCost)} stock cost assigned`
              : "No account slots yet."}
          </p>
          {!link && <SetUpSlotsForm kind={kind} parentId={id} defaultCount={defaultCount} existing={originals} />}
          {!perAccount && (
            <p className="text-xs text-muted-foreground">
              This order was logged before per-account warranty, so warranty dates aren&apos;t tracked here.
            </p>
          )}
        </CardContent>
      </Card>

      {notPaidLink ? (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">Profit is worked out once this order is paid.</CardContent>
        </Card>
      ) : (
        <ProfitCard profit={profit} typedProfitCents={typedProfitCents} />
      )}

      <SaleSourceCard sale={{ kind, id }} />

      {slots.map((s) => {
        const original = s.replacesSlotId ? byId.get(s.replacesSlotId) : undefined;
        const hasReplacement = replacedIds.has(s.id);
        const events = history.filter((h) => h.slotId === s.id);
        return (
          <Card key={s.id}>
            <CardContent className="space-y-3 pt-6">
              <p className="text-center font-medium">
                Account {s.position}
                {original && (
                  <span className="ml-2 text-xs text-brand-warning">replaces account {original.position}</span>
                )}
                {hasReplacement && <span className="ml-2 text-xs text-muted-foreground">replaced</span>}
              </p>
              <RecipientForm slotId={s.id} initial={s.recipient ?? ""} />
              <SlotControls
                slotRef={`s:${s.id}`}
                assigned={s.stockAccountId ? { label: assignedLabel(s), href: `/admin/inventory/${s.stockAccountId}` } : null}
                deliveredDay={s.deliveredAt ? shopDateString(s.deliveredAt) : null}
                deliveredLabel={s.deliveredAt ? formatDate(s.deliveredAt) : null}
                maxDay={shopToday()}
                warrantyText={warrantyText(
                  accountWarranty({
                    perAccount,
                    kind,
                    deliveredAt: s.deliveredAt,
                    originalDeliveredAt: original?.deliveredAt ?? null,
                    isReplacement: Boolean(s.replacesSlotId),
                  }),
                )}
                canAssign={!s.deliveredAt && !hasReplacement && (!link || (link.storedStatus !== "cancelled" && link.storedStatus !== "expired"))}
                canReplace={Boolean(s.deliveredAt) && !s.replacesSlotId && !hasReplacement && !notPaidLink}
                deliveryLocked={
                  notPaidLink
                    ? {
                        text: s.deliveredAt
                          ? "Recorded as handed over before payment."
                          : "This order is not paid yet, so this account can't be marked delivered.",
                        exceptionSlotId: link?.storedStatus === "unpaid" && s.stockAccountId && !s.replacesSlotId ? s.id : null,
                      }
                    : undefined
                }
                replaceBlockedText={s.replacesSlotId ? "This is the replacement. One replacement per account." : null}
                isReplacement={Boolean(s.replacesSlotId)}
                options={options}
              />
              {events.length > 0 && (
                <ul className="space-y-0.5 text-center text-xs text-muted-foreground">
                  {events.map((h, i) => (
                    <li key={i}>
                      {h.action === "assign" ? "Assigned" : "Unassigned"} {formatDate(h.createdAt)}
                      {h.costCents != null ? ` at ${formatMoney(h.costCents)}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
