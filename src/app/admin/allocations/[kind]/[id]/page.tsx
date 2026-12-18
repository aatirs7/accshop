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
import { NEW_ORDERS_FROM, slotOrderFinance } from "@/lib/finance/reports";
import { PageHeader } from "@/components/crm/page-header";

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
  let revenueCents: number;
  let typedProfitCents: number;
  let soldAccounts: number | null;
  if (kind === "bulk") {
    const [b] = await db.select().from(bulkSales).where(eq(bulkSales.id, id));
    if (!b) notFound();
    title = b.coachName;
    meta = `Bulk order · ${b.accounts} accounts · ${formatMoney(b.revenueCents)} · ${formatDate(b.soldAt)}`;
    createdAt = b.createdAt;
    defaultCount = b.accounts;
    revenueCents = b.revenueCents;
    typedProfitCents = b.profitCents;
    soldAccounts = b.accounts;
  } else {
    const [m] = await db.select().from(manualOrders).where(eq(manualOrders.id, id));
    if (!m) notFound();
    title = m.customerName;
    meta = `Manual order · ${formatMoney(m.amountCents)} · ${formatDate(m.soldAt)}`;
    createdAt = m.createdAt;
    defaultCount = 1;
    revenueCents = m.amountCents;
    typedProfitCents = m.profitCents;
    soldAccounts = null;
  }

  const [slots, stockRows] = await Promise.all([slotsForParent(db, kind, id), availableStockOptions(db)]);
  const history = await slotHistory(db, slots.map((s) => s.id));
  const isNew = createdAt >= NEW_ORDERS_FROM;
  const profit = isNew ? (await slotOrderFinance(db, kind, [{ id, revenueCents, accounts: soldAccounts }])).get(id) ?? null : null;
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

      <Card>
        <CardContent className="space-y-3 pt-6 text-center">
          <p className="text-sm text-muted-foreground">
            {slots.length
              ? `${originals} account slots · ${delivered} delivered · ${formatMoney(assignedCost)} stock cost assigned`
              : "No account slots yet."}
          </p>
          <SetUpSlotsForm kind={kind} parentId={id} defaultCount={defaultCount} existing={originals} />
          {!perAccount && (
            <p className="text-xs text-muted-foreground">
              This order was logged before per-account warranty, so warranty dates aren&apos;t tracked here.
            </p>
          )}
        </CardContent>
      </Card>

      <ProfitCard profit={profit} typedProfitCents={typedProfitCents} />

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
                canAssign={!s.deliveredAt && !hasReplacement}
                canReplace={Boolean(s.deliveredAt) && !s.replacesSlotId && !hasReplacement}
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
