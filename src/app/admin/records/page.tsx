import Link from "next/link";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { asc, desc, eq, isNull } from "drizzle-orm";
import { bulkPaymentLinks, bulkSales, suppliers } from "@/lib/db/schema";
import { recentManualOrders, recentReplacements } from "@/lib/db/queries/reporting";
import { deleteBulkSale } from "@/actions/admin/bulk-sales";
import { deleteManualOrder } from "@/actions/admin/manual-orders";
import { deleteReplacement } from "@/actions/admin/replacements";
import { markDuplicateReviewedAction } from "@/actions/admin/slots";
import { formatDate, formatMoney } from "@/lib/format";
import { NEW_ORDERS_FROM, manualTypedProfit, newOrders } from "@/lib/finance/reports";
import { availableStockOptions, replaceableAccounts, suspectedDuplicateReplacements } from "@/lib/inventory/slots";
import { stockOptionLabels } from "@/lib/inventory/slot-view";
import { draftsFor, listTags } from "@/lib/sources/store";
import { ActionButton } from "@/components/admin/action-button";
import { BulkSaleForm } from "@/components/admin/bulk-sale-form";
import { ManualOrderForm } from "@/components/admin/manual-order-form";
import { EditBulkSaleButton, EditManualOrderButton } from "@/components/admin/edit-entry-buttons";
import { OverviewReplacementForm } from "@/components/admin/account-slot";
import { OrderProfitCell } from "@/components/admin/profit-breakdown";
import { PageHeader } from "@/components/crm/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const dynamic = "force-dynamic";
export const metadata = { title: "Manual records" };

const LIST = 50;

/**
 * Sales and replacements entered by hand. These used to sit on the
 * Overview; they moved here unchanged (same forms, same Edit and Remove,
 * same totals). Each form stays closed until you open it on purpose.
 */
export default async function RecordsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  await requireAdminPage();
  const open = (await searchParams).new;
  const [fresh, manualEntries, bulkEntries, replEntries, replaceable, stockRows, suspectedDupes, supplierRows] = await Promise.all([
    newOrders(db),
    recentManualOrders(LIST),
    // Only bulk orders typed in by hand; payment link orders are listed on Orders.
    db
      .select({ b: bulkSales })
      .from(bulkSales)
      .leftJoin(bulkPaymentLinks, eq(bulkPaymentLinks.bulkSaleId, bulkSales.id))
      .where(isNull(bulkPaymentLinks.bulkSaleId))
      .orderBy(desc(bulkSales.soldAt), desc(bulkSales.createdAt))
      .limit(LIST)
      .then((rows) => rows.map((r) => r.b)),
    recentReplacements(LIST),
    replaceableAccounts(db),
    availableStockOptions(db),
    suspectedDuplicateReplacements(db),
    db.select({ id: suppliers.id, name: suppliers.name, defaultCostCents: suppliers.defaultCostCents, active: suppliers.active }).from(suppliers).orderBy(asc(suppliers.name)),
  ]);
  const [tags, manualSources, bulkSources] = await Promise.all([
    listTags(db),
    draftsFor(db, "manual", manualEntries.map((o) => o.id)),
    draftsFor(db, "bulk", bulkEntries.map((b) => b.id)),
  ]);
  const activeSuppliers = supplierRows.filter((s) => s.active);
  const freshById = new Map(fresh.map((o) => [o.id, o]));
  const replaceOptions = [
    ...replaceable.site.map((d) => ({ id: `d:${d.id}`, label: `${d.orderCode} · delivered ${d.deliveredAt ? formatDate(d.deliveredAt) : ""}` })),
    ...replaceable.other.map((sl) => ({
      id: `s:${sl.id}`,
      label: `${sl.kind === "bulk" ? `Bulk, ${sl.coach ?? ""}` : `Manual, ${sl.customer ?? ""}`} · account ${sl.position}${sl.recipient ? ` (${sl.recipient})` : ""} · delivered ${
        sl.deliveredAt ? formatDate(sl.deliveredAt) : ""
      }`,
    })),
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        marker="manual records"
        title="Manual records"
        back={{ href: "/admin/finances", label: "finances" }}
        description="Sales paid outside the CRM and replacements, entered by hand. For a partner sale, use a payment link instead."
        action={
          <Link href="/admin/payment-links/new" className="rounded-full border border-primary/50 px-3 py-1.5 text-sm hover:bg-primary/10">
            New payment link
          </Link>
        }
      />

      <Card id="manual-sale" className="scroll-mt-24">
        <CardHeader>
          <CardTitle className="text-base">Manual sales</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <details open={open === "manual"} className="rounded-lg border border-border/60 p-4">
            <summary className="cursor-pointer text-sm font-medium">Record a manual sale</summary>
            <div className="mt-4">
              <ManualOrderForm suppliers={activeSuppliers} tags={tags} />
            </div>
          </details>
          {manualEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No manual sales recorded.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {manualEntries.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(o.soldAt)}</TableCell>
                    <TableCell>
                      <span className="font-medium">{o.customerName}</span>
                      {o.notes && <span className="ml-2 text-xs text-muted-foreground">{o.notes}</span>}
                    </TableCell>
                    <TableCell className="text-right">{formatMoney(o.amountCents)}</TableCell>
                    <TableCell className="text-right">
                      <OrderProfitCell order={freshById.get(o.id)} typedProfitCents={manualTypedProfit(o)} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Link href={`/admin/allocations/manual/${o.id}`} className="mr-2 text-xs underline">
                        Accounts
                      </Link>
                      <EditManualOrderButton
                        entry={{ id: o.id, customerName: o.customerName, soldOn: o.soldAt.toISOString().slice(0, 10), amountCents: o.amountCents, profitCents: manualTypedProfit(o), notes: o.notes, accounts: o.accounts, supplierId: o.supplierId, older: o.createdAt < NEW_ORDERS_FROM, source: manualSources.get(o.id) ?? null }}
                        tags={tags}
                        // Keeps a supplier that was picked and later switched off in the list.
                        suppliers={supplierRows.filter((s) => s.active || s.id === o.supplierId)}
                      />
                      <ActionButton
                        action={deleteManualOrder.bind(null, o.id)}
                        variant="ghost"
                        confirmText={`Remove the order for ${o.customerName}? The amount will come off the totals.`}
                        successText="Order removed"
                      >
                        Remove
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {manualEntries.length === LIST && (
            <p className="text-center text-xs text-muted-foreground">
              Showing the newest {LIST}. Every one is on <Link href="/admin/orders?type=manual" className="underline">Orders</Link>.
            </p>
          )}
        </CardContent>
      </Card>

      <Card id="bulk-by-hand" className="scroll-mt-24">
        <CardHeader>
          <CardTitle className="text-base">Bulk orders entered by hand</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <details open={open === "bulk"} className="rounded-lg border border-border/60 p-4">
            <summary className="cursor-pointer text-sm font-medium">Record a bulk order by hand</summary>
            <p className="mt-2 text-xs text-muted-foreground">Only for a sale paid outside a payment link. A payment link already makes its own bulk order.</p>
            <div className="mt-4">
              <BulkSaleForm tags={tags} />
            </div>
          </details>
          {bulkEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No bulk orders entered by hand.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Coach</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {bulkEntries.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(b.soldAt)}</TableCell>
                    <TableCell>
                      <span className="font-medium">{b.coachName}</span>
                      {b.notes && <span className="ml-2 text-xs text-muted-foreground">{b.notes}</span>}
                    </TableCell>
                    <TableCell className="text-right">{b.accounts}</TableCell>
                    <TableCell className="text-right">{formatMoney(b.revenueCents)}</TableCell>
                    <TableCell className="text-right">
                      <OrderProfitCell order={freshById.get(b.id)} typedProfitCents={b.profitCents} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Link href={`/admin/allocations/bulk/${b.id}`} className="mr-2 text-xs underline">
                        Accounts
                      </Link>
                      <EditBulkSaleButton
                        entry={{ id: b.id, coachName: b.coachName, accounts: b.accounts, soldOn: b.soldAt.toISOString().slice(0, 10), revenueCents: b.revenueCents, profitCents: b.profitCents, notes: b.notes, source: bulkSources.get(b.id) ?? null }}
                        tags={tags}
                      />
                      <ActionButton
                        action={deleteBulkSale.bind(null, b.id)}
                        variant="ghost"
                        confirmText={`Remove the bulk order for ${b.coachName}? The revenue and profit will come off the totals.`}
                        successText="Bulk order removed"
                      >
                        Remove
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {bulkEntries.length === LIST && (
            <p className="text-center text-xs text-muted-foreground">
              Showing the newest {LIST}. Every one is on <Link href="/admin/orders?type=bulk" className="underline">Orders</Link>.
            </p>
          )}
        </CardContent>
      </Card>

      <Card id="replacement" className="scroll-mt-24">
        <CardHeader>
          <CardTitle className="text-base">Replacements</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <details open={open === "replacement"} className="rounded-lg border border-border/60 p-4">
            <summary className="cursor-pointer text-sm font-medium">Record a replacement</summary>
            <div className="mt-4 space-y-3">
              <OverviewReplacementForm accounts={replaceOptions} options={stockOptionLabels(stockRows)} />
              <p className="text-center text-xs text-muted-foreground">
                A Replace on a claim or on an order counts here too, once, at the actual cost. Older entries keep the cost they were saved with.
              </p>
            </div>
          </details>

          {suspectedDupes.length > 0 && (
            <div className="space-y-3 rounded-md border border-brand-warning/50 p-4 text-center">
              <p className="text-sm font-medium text-brand-warning">
                Check these: an older replacement entry and a claim replacement on the same days may be the same event
              </p>
              <ul className="space-y-3 text-sm">
                {suspectedDupes.map((d) => (
                  <li key={`${d.replacementId}-${d.claimId}`} className="space-y-1">
                    <p>
                      Entry {formatDate(d.replacedAt)}, {d.accounts} account{d.accounts === 1 ? "" : "s"}, {formatMoney(d.costCents)} and claim on{" "}
                      <Link href={`/admin/orders/${d.orderCode}`} className="underline">
                        {d.orderCode}
                      </Link>{" "}
                      replaced {d.claimResolvedAt ? formatDate(d.claimResolvedAt) : ""}
                      {d.claimReplacementCostCents != null ? ` (that account cost ${formatMoney(d.claimReplacementCostCents)} in site cost)` : ""}.
                    </p>
                    <p className="text-xs text-muted-foreground">Nothing has been changed. If it is a double count, remove the entry below.</p>
                    <ActionButton action={markDuplicateReviewedAction.bind(null, d.replacementId)} variant="outline" successText="Marked reviewed">
                      Reviewed, keep both
                    </ActionButton>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {replEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No replacements recorded.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {replEntries.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(r.replacedAt)}</TableCell>
                    <TableCell className="text-right">{r.accounts}</TableCell>
                    <TableCell className="text-right font-medium text-brand-gold">{formatMoney(r.costCents)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{r.notes}</TableCell>
                    <TableCell className="text-right">
                      {r.slotId ? (
                        <span className="whitespace-nowrap text-xs text-muted-foreground">From inventory</span>
                      ) : (
                        <ActionButton
                          action={deleteReplacement.bind(null, r.id)}
                          variant="ghost"
                          confirmText={`Remove this replacement of ${r.accounts} account${r.accounts === 1 ? "" : "s"}? The cost will come back onto profit.`}
                          successText="Replacement removed"
                        >
                          Remove
                        </ActionButton>
                      )}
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
