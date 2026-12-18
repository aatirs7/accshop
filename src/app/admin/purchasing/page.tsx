import Link from "next/link";
import { asc } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { suppliers } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { shopToday } from "@/lib/orders/status";
import { PAYMENT_KINDS, PAYMENT_KIND_LABEL, STATUS_LABEL } from "@/lib/purchasing/math";
import { listPurchaseOrders, paymentsFor, supplierBalances } from "@/lib/purchasing/store";
import { NewPurchaseOrderForm, PaymentForm, ReversePaymentButton } from "@/components/admin/purchasing";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Purchasing" };

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-center">
      <p className="font-display text-lg">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

export default async function PurchasingPage() {
  await requireAdminPage();
  const today = shopToday();
  const [supplierList, orders, balances, ledger] = await Promise.all([
    db.query.suppliers.findMany({ orderBy: asc(suppliers.name), columns: { id: true, name: true, active: true } }),
    listPurchaseOrders(db),
    supplierBalances(db),
    paymentsFor(db, {}, 50),
  ]);
  const nameOf = new Map(supplierList.map((s) => [s.id, s.name]));
  const supplierOptions = supplierList.filter((s) => s.active).map((s) => ({ id: s.id, label: s.name }));
  const orderOptions = orders
    .filter((o) => o.status !== "draft")
    .map((o) => ({ id: o.po.id, supplierId: o.po.supplierId, label: `${o.po.reference} · ${o.po.units} at ${formatMoney(o.po.unitPriceCents)}` }));

  return (
    <div className="space-y-6">
      <PageHeader
        marker="purchasing"
        title="Purchasing"
        description="Purchase orders to suppliers, what arrived, and the money you recorded. Records only: nothing here pays anyone or messages a supplier."
        action={
          <>
            <Link href="/admin/purchasing/finance" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">Supplier finance</Link>
            <Link href="/admin/suppliers" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">Suppliers</Link>
            <Link href="/admin/inventory" className="rounded-md border border-border/60 px-3 py-2 text-sm hover:border-primary/60">Inventory</Link>
          </>
        }
      />

      <SectionLabel>balance with each supplier</SectionLabel>
      {balances.size === 0 ? (
        <p className="text-center text-sm text-muted-foreground">No purchase orders or payments recorded yet.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {[...balances.entries()].map(([id, b]) => (
            <Card key={id}>
              <CardHeader>
                <CardTitle className="text-center text-base">{nameOf.get(id) ?? "Supplier"}</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Figure label="Cash paid (net of refunds)" value={formatMoney(b.cashPaidCents - b.refundsCents)} />
                <Figure label="Received, at agreed price" value={formatMoney(b.receivedValueCents)} />
                <Figure label="Unused advance" value={formatMoney(b.advanceOutstandingCents)} />
                <Figure label="Payable" value={formatMoney(b.payableCents)} />
                <Figure label="Supplier credits" value={formatMoney(b.creditsCents)} />
                <Figure label="Units owed" value={String(b.unitsOwed)} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <SectionLabel>purchase orders</SectionLabel>
      {orders.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">No purchase orders yet.</p>
      ) : (
        <ul className="space-y-2">
          {orders.map((o) => (
            <li key={o.po.id}>
              <Link
                href={`/admin/purchasing/${o.po.id}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3 hover:border-primary/60"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm">{o.po.reference}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {nameOf.get(o.po.supplierId)} · {o.po.units} at {formatMoney(o.po.unitPriceCents)} · {o.counts.accepted} accepted, {o.figures.unitsOwed} owed
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge variant="outline">{STATUS_LABEL[o.status]}</Badge>
                  {o.po.isTest && <Badge variant="secondary">Test</Badge>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">New purchase order</CardTitle>
          </CardHeader>
          <CardContent>
            {supplierOptions.length === 0 ? (
              <p className="text-center text-sm text-muted-foreground">Add a supplier on the Suppliers page first.</p>
            ) : (
              <NewPurchaseOrderForm suppliers={supplierOptions} today={today} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">Record a payment, advance, refund or credit</CardTitle>
          </CardHeader>
          <CardContent>
            <PaymentForm
              suppliers={supplierOptions}
              orders={orderOptions}
              kinds={PAYMENT_KINDS.map((k) => ({ id: k, label: PAYMENT_KIND_LABEL[k] }))}
              today={today}
            />
          </CardContent>
        </Card>
      </div>

      <SectionLabel>payment ledger, newest first</SectionLabel>
      {ledger.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ul className="space-y-2">
          {ledger.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm">
                  {formatMoney(p.amountCents)} · {PAYMENT_KIND_LABEL[p.kind as keyof typeof PAYMENT_KIND_LABEL] ?? p.kind}
                  {p.reversesId ? " (reversal)" : ""}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {p.supplierName}
                  {p.poReference ? ` · ${p.poReference}` : ""} · {p.paidOn}
                  {p.method ? ` · ${p.method}` : ""}
                  {p.reference ? ` · ref ${p.reference}` : ""}
                  {p.note ? ` · ${p.note}` : ""}
                </p>
              </div>
              <div className="shrink-0">
                {p.reversed ? (
                  <Badge variant="outline">Reversed</Badge>
                ) : p.reversesId ? null : (
                  <ReversePaymentButton paymentId={p.id} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
