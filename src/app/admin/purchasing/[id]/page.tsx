import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { suppliers } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { shopToday } from "@/lib/orders/status";
import { STATUS_LABEL as STOCK_STATUS_LABEL } from "@/lib/inventory/shared";
import { OUTCOME_LABEL, PAYMENT_KINDS, PAYMENT_KIND_LABEL, STATUS_LABEL, UNIT_OUTCOMES } from "@/lib/purchasing/math";
import { paymentsFor, poEvents, poReceipts, purchaseOrderSnapshot, unlinkedStock } from "@/lib/purchasing/store";
import {
  CancelPurchaseOrderForm,
  EditPurchaseOrderForm,
  MarkOrderedButton,
  OutcomeForm,
  PaymentForm,
  ReceiptForm,
  ReversePaymentButton,
} from "@/components/admin/purchasing";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const EVENT_LABEL: Record<string, string> = {
  created: "Created as draft",
  edited: "Edited",
  status_changed: "Status changed",
  receipt_recorded: "Delivery recorded",
  unit_outcome: "Rejected unit outcome",
  payment_recorded: "Payment entry recorded",
  payment_reversed: "Payment entry reversed",
  cancelled: "Cancelled",
};

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-center">
      <p className="font-display text-lg">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function describe(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail)) {
    if (v == null || k.endsWith("Id")) continue;
    if (typeof v === "object") {
      parts.push(`${k}: ${Object.entries(v as Record<string, unknown>).map(([a, b]) => `${a} ${typeof b === "number" && a.endsWith("Cents") ? formatMoney(b) : String(b)}`).join(", ")}`);
    } else {
      parts.push(`${k.replace(/Cents$/, "")} ${typeof v === "number" && k.endsWith("Cents") ? formatMoney(v) : String(v)}`);
    }
  }
  return parts.join(" · ");
}

export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  const snap = await purchaseOrderSnapshot(db, id);
  if (!snap) notFound();
  const { po, counts, figures, status } = snap;
  const today = shopToday();
  const [supplier, receipts, events, ledger, loose] = await Promise.all([
    db.query.suppliers.findFirst({ where: eq(suppliers.id, po.supplierId), columns: { id: true, name: true } }),
    poReceipts(db, po.id),
    poEvents(db, po.id),
    paymentsFor(db, { purchaseOrderId: po.id }),
    status === "ordered" || status === "partial" ? unlinkedStock(db, po.supplierId) : Promise.resolve([]),
  ]);

  const batches = new Map<string, { batchId: string; ids: string[]; first: Date; statuses: Record<string, number> }>();
  for (const s of loose) {
    const k = s.batchId ?? s.id;
    const b = batches.get(k) ?? { batchId: k, ids: [], first: s.createdAt, statuses: {} };
    b.ids.push(s.id);
    b.statuses[s.reviewStatus] = (b.statuses[s.reviewStatus] ?? 0) + 1;
    if (s.createdAt < b.first) b.first = s.createdAt;
    batches.set(k, b);
  }
  const batchOptions = [...batches.values()].map((b) => ({
    batchId: b.batchId,
    ids: b.ids,
    label: `${b.ids.length} ${b.ids.length === 1 ? "account" : "accounts"} submitted ${formatDate(b.first)} (${Object.entries(b.statuses)
      .map(([st, n]) => `${n} ${STOCK_STATUS_LABEL[st as keyof typeof STOCK_STATUS_LABEL]?.toLowerCase() ?? st}`)
      .join(", ")})`,
  }));
  const open = status === "ordered" || status === "partial";

  return (
    <div className="space-y-6">
      <PageHeader
        marker="purchase order"
        back={{ href: "/admin/purchasing", label: "Purchasing" }}
        title={po.reference}
        meta={
          <>
            {supplier?.name} · {po.units} at {formatMoney(po.unitPriceCents)} · {po.paymentTerms === "prepay" ? "prepay" : "pay after receipt"}
            {po.expectedOn ? ` · expected ${po.expectedOn}` : ""}
          </>
        }
        action={
          <>
            <Badge variant="outline">{STATUS_LABEL[status]}</Badge>
            {po.isTest && <Badge variant="secondary">Test</Badge>}
          </>
        }
      />

      <Card>
        <CardContent className="grid grid-cols-2 gap-4 pt-6 sm:grid-cols-4">
          <Figure label="Submitted" value={String(counts.submitted)} />
          <Figure label="Pending review" value={String(counts.pending)} />
          <Figure label="Accepted" value={String(counts.accepted)} />
          <Figure label="Rejected" value={String(counts.rejected)} />
          <Figure label="Still owed" value={String(figures.unitsOwed)} />
          <Figure label="Cancelled" value={String(po.unitsCancelled)} />
          <Figure label="Received, at agreed price" value={formatMoney(figures.receivedValueCents)} />
          <Figure label="Order value now" value={formatMoney(figures.committedValueCents)} />
          <Figure label="Cash paid" value={formatMoney(figures.cashPaidCents)} />
          <Figure label="Refunds and credits" value={formatMoney(figures.refundsCents + figures.creditsCents)} />
          <Figure label="Unused advance" value={formatMoney(figures.advanceOutstandingCents)} />
          <Figure label="Payable" value={formatMoney(figures.payableCents)} />
        </CardContent>
      </Card>
      {status === "cancelled" && figures.advanceOutstandingCents > 0 && (
        <p className="text-center text-sm text-brand-warning">
          Cancelled with {formatMoney(figures.advanceOutstandingCents)} paid and not covered by accepted units. Record the refund when it arrives, or leave it as credit with this supplier.
        </p>
      )}
      {figures.rejectedAwaitingOutcome > 0 && (
        <p className="text-center text-sm text-brand-warning">
          {figures.rejectedAwaitingOutcome} rejected {figures.rejectedAwaitingOutcome === 1 ? "unit needs" : "units need"} an outcome below.
        </p>
      )}

      {status === "draft" && (
        <div className="flex justify-center">
          <MarkOrderedButton poId={po.id} />
        </div>
      )}

      {open && (
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">Record a delivery</CardTitle>
          </CardHeader>
          <CardContent>
            <ReceiptForm poId={po.id} owed={figures.unitsOwed} today={today} batches={batchOptions} />
          </CardContent>
        </Card>
      )}

      <SectionLabel>deliveries</SectionLabel>
      {receipts.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">Nothing received on this order yet.</p>
      ) : (
        <div className="space-y-3">
          {receipts.map((r) => (
            <Card key={r.id}>
              <CardHeader>
                <CardTitle className="text-center text-sm">
                  Arrived {r.receivedOn} · {r.units.length} {r.units.length === 1 ? "unit" : "units"}
                  {r.note ? ` · ${r.note}` : ""}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {r.units.map((u) => (
                    <li key={u.id} className="space-y-2 rounded-lg border border-border/60 px-3 py-2">
                      <div className="flex items-center justify-between gap-3">
                        <Link href={`/admin/inventory/${u.id}`} className="font-mono text-sm hover:underline">{u.hint ?? "•••"}</Link>
                        <Badge variant="outline">{u.used ? "Assigned" : STOCK_STATUS_LABEL[u.reviewStatus]}</Badge>
                      </div>
                      {u.reviewStatus === "rejected" &&
                        (u.outcome ? (
                          <p className="text-center text-xs text-muted-foreground">{OUTCOME_LABEL[u.outcome as keyof typeof OUTCOME_LABEL] ?? u.outcome}</p>
                        ) : (
                          <OutcomeForm poId={po.id} stockAccountId={u.id} options={UNIT_OUTCOMES.map((o) => ({ id: o, label: OUTCOME_LABEL[o] }))} />
                        ))}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <SectionLabel>payments on this order</SectionLabel>
      {ledger.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">No payments recorded against this order.</p>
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
                  {p.paidOn}
                  {p.method ? ` · ${p.method}` : ""}
                  {p.reference ? ` · ref ${p.reference}` : ""}
                  {p.note ? ` · ${p.note}` : ""}
                </p>
              </div>
              <div className="shrink-0">
                {p.reversed ? <Badge variant="outline">Reversed</Badge> : p.reversesId ? null : <ReversePaymentButton paymentId={p.id} />}
              </div>
            </li>
          ))}
        </ul>
      )}
      {status !== "draft" && (
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">Record money for this order</CardTitle>
          </CardHeader>
          <CardContent>
            <PaymentForm
              suppliers={[]}
              orders={[]}
              kinds={PAYMENT_KINDS.map((k) => ({ id: k, label: PAYMENT_KIND_LABEL[k] }))}
              today={today}
              fixedSupplierId={po.supplierId}
              fixedOrderId={po.id}
            />
          </CardContent>
        </Card>
      )}

      {status !== "cancelled" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-center text-base">Edit</CardTitle>
            </CardHeader>
            <CardContent>
              <EditPurchaseOrderForm
                poId={po.id}
                draft={status === "draft"}
                units={po.units}
                unitPrice={(po.unitPriceCents / 100).toFixed(2)}
                paymentTerms={po.paymentTerms}
                expectedOn={po.expectedOn}
                notes={po.notes}
              />
            </CardContent>
          </Card>
          {status !== "received" && (
            <Card>
              <CardHeader>
                <CardTitle className="text-center text-base">Cancel what&apos;s still owed</CardTitle>
              </CardHeader>
              <CardContent>
                <CancelPurchaseOrderForm poId={po.id} owed={figures.unitsOwed} />
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <SectionLabel>history (cannot be edited)</SectionLabel>
      <ul className="space-y-2">
        {events.map((e) => (
          <li key={e.id} className="rounded-lg border border-border/60 px-4 py-3 text-center">
            <p className="text-sm">{EVENT_LABEL[e.action] ?? e.action}</p>
            <p className="text-xs text-muted-foreground">
              {formatDate(e.createdAt)}
              {Object.keys(e.detail ?? {}).length ? ` · ${describe(e.detail)}` : ""}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
