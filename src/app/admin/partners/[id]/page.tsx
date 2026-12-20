import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  orders,
  partnerPricingRules,
  partners,
  products,
} from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { deletePricingRule } from "@/actions/admin/partners";
import { ActionButton } from "@/components/admin/action-button";
import {
  PartnerSettingsControls,
  PricingRuleForm,
} from "@/components/admin/queue-actions";
import { Badge } from "@/components/ui/badge";
import { env } from "@/lib/env";
import { wholesaleFormData } from "@/lib/wholesale/form-data";
import { LinkContactEmailForm } from "@/components/admin/create-partner-form";
import { STATUS_LABEL, payPath, wholesaleSummaries } from "@/lib/wholesale/store";
import { CopyLinkButton, WholesaleLinkForm } from "@/components/admin/wholesale";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { partnerAttribution } from "@/lib/partners/attribution";
import { emailCodesAvailable, portalOn } from "@/lib/portal/config";
import { adminMemberList } from "@/lib/portal/members";
import { PartnerMembers } from "@/components/admin/partner-members";
import { PartnerBrand } from "@/components/admin/partner-brand";
import { PartnerHandover } from "@/components/admin/partner-handover";
import { handoverStockOptions, unitsAwaitingHandover } from "@/lib/portal/handover";
import { brandFor } from "@/lib/portal/brand";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export default async function AdminPartnerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdminPage();
  const { id } = await params;
  const partner = await db.query.partners.findFirst({
    where: eq(partners.id, id),
    with: { user: true },
  });
  if (!partner) notFound();

  const portal = portalOn();
  const [rules, productList, partnerOrders, linkForm, linkOrders, totals, members] = await Promise.all([
    db.query.partnerPricingRules.findMany({
      where: eq(partnerPricingRules.partnerId, id),
      with: { product: true },
      orderBy: [asc(partnerPricingRules.productId), asc(partnerPricingRules.minQty)],
    }),
    db.query.products.findMany({
      where: eq(products.active, true),
      orderBy: asc(products.sort),
    }),
    db.query.orders.findMany({
      where: eq(orders.partnerId, id),
      with: { product: true },
      orderBy: desc(orders.createdAt),
      limit: 50,
    }),
    wholesaleFormData(),
    wholesaleSummaries(db, { partnerId: id }),
    partnerAttribution(db, [id]),
    portal ? adminMemberList(db, id) : Promise.resolve([]),
  ]);
  const awaiting = await unitsAwaitingHandover(db, id);
  const handoverStock = await handoverStockOptions(db, [...new Set(awaiting.filter((u) => !u.hasStock).map((u) => u.productId))]);
  const t = totals.get(id)!;
  const w = t.wholesale;
  const accounts = (n: number) => `${n} ${n === 1 ? "account" : "accounts"}`;
  const ordersN = (n: number) => `${n} ${n === 1 ? "order" : "orders"}`;
  const notCounted = [
    w.unpaid.orders ? `${ordersN(w.unpaid.orders)} unpaid, ${formatMoney(w.unpaid.cents)}` : "",
    w.review.orders ? `${ordersN(w.review.orders)} need a look, ${formatMoney(w.review.cents)}` : "",
    w.closed.orders ? `${ordersN(w.closed.orders)} expired or cancelled` : "",
    w.refunded.orders ? `${ordersN(w.refunded.orders)} refunded, ${formatMoney(w.refunded.cents)}` : "",
  ].filter(Boolean);

  const accrued = t.commission.owedCents;
  const paidOut = t.commission.paidOutCents;
  const SOURCE_LABEL: Record<string, string> = { partner: "Partner's own order", referral: "Referred", retail: "Retail" };

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/partners"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← All partners
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            {partner.businessName}
          </h1>
          <Badge
            variant="outline"
            className={
              partner.status === "approved"
                ? "border-brand-success/50 text-brand-success"
                : "border-destructive/50 text-destructive"
            }
          >
            {partner.status}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {partner.user ? partner.user.email : "No contact email, no login"}
          {partner.approvedAt && ` · partner since ${formatDate(partner.approvedAt)}`}
          {partner.commissionRateBps
            ? ` · ${partner.commissionRateBps / 100}% referral commission`
            : " · no referral commission"}
        </p>
        {partner.notes && (
          <p className="mt-2 text-sm text-muted-foreground">{partner.notes}</p>
        )}
        <div className="mt-4">
          <PartnerSettingsControls
            partnerId={partner.id}
            commissionRateBps={partner.commissionRateBps}
            status={partner.status}
            hasLogin={Boolean(partner.user)}
          />
        </div>
        {!partner.user && (
          <div className="mt-4">
            <LinkContactEmailForm partnerId={partner.id} />
          </div>
        )}
      </div>

      {portal && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Portal members</CardTitle>
          </CardHeader>
          <CardContent>
            <PartnerMembers
              partnerId={partner.id}
              partnerApproved={partner.status === "approved"}
              portalOpen={Boolean(partner.portalEnabledAt)}
              emailCodesReady={emailCodesAvailable()}
              members={members.map((m) => ({
                ...m,
                addedAt: m.addedAt.toISOString(),
                removedAt: m.removedAt?.toISOString() ?? null,
                lastSignInAt: m.lastSignInAt?.toISOString() ?? null,
              }))}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Hand over paid units</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">
            One step per unit: pick the verified stock account if none is assigned yet, then the day you handed it over. This uses the same assign and delivered steps as the order page, so stock and accounting are unchanged, and the unit&apos;s 14 day warranty starts on that day. The partner records their own onward distribution in the portal.
          </p>
          <PartnerHandover
            partnerId={partner.id}
            units={awaiting.map((u) => ({ slotId: u.slotId, orderCode: u.orderCode, position: u.position, hasStock: Boolean(u.hasStock), productId: u.productId }))}
            stock={handoverStock.map((s) => ({ id: s.id, productId: s.productId, hint: s.hint, supplierName: s.supplierName }))}
          />
        </CardContent>
      </Card>

      {portal && (
        <p className="text-center text-sm">
          <a href={`/admin/partners/${partner.id}/portal-preview`} className="text-brand-gold underline-offset-4 hover:underline">
            Preview this partner&apos;s portal
          </a>
        </p>
      )}

      {portal && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Portal look</CardTitle>
          </CardHeader>
          <CardContent>
            {(() => {
              const b = brandFor(partner.portalBrand, partner.businessName);
              return <PartnerBrand partnerId={partner.id} businessName={partner.businessName} displayName={b.displayName} accent={b.accent} />;
            })()}
          </CardContent>
        </Card>
      )}

      <div className="space-y-2">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Wholesale purchases</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Paid wholesale</p>
              <p className="mt-1 font-display text-2xl text-brand-gold">{formatMoney(w.paid.cents)}</p>
              <p className="text-xs text-muted-foreground">
                {accounts(w.paid.accounts)} on {ordersN(w.paid.orders)}
                {w.paidSite.orders > 0 && ` (${w.paidLinks.orders} by payment link, ${w.paidSite.orders} on the site)`}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Still to deliver</p>
              <p className={`mt-1 font-display text-2xl ${w.toDeliver ? "text-brand-warning" : ""}`}>{w.toDeliver}</p>
              <p className="text-xs text-muted-foreground">{w.toDeliver ? `accounts on ${ordersN(w.toDeliverOrders)}` : "nothing owed"}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Not counted as paid</p>
              <p className="mt-1 font-display text-2xl">{formatMoney(w.unpaid.cents + w.review.cents)}</p>
              <p className="text-xs text-muted-foreground">{notCounted.length ? notCounted.join("; ") : "nothing waiting"}</p>
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="space-y-2">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Referred retail sales and commission</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Referred sales, paid</p>
              <p className="mt-1 font-display text-2xl">{formatMoney(t.referred.paid.cents)}</p>
              <p className="text-xs text-muted-foreground">
                {accounts(t.referred.paid.accounts)} on {ordersN(t.referred.paid.orders)}
                {t.referred.refunded.orders > 0 && `; ${t.referred.refunded.orders} refunded`}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">
                Commission owed
              </p>
              <p className="mt-1 font-display text-2xl">{formatMoney(accrued)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">
                Commission paid out
              </p>
              <p className="mt-1 font-display text-2xl">{formatMoney(paidOut)}</p>
            </CardContent>
          </Card>
        </div>
        <p className="text-xs text-muted-foreground">Only paid orders count. Refunded orders add nothing, as in your revenue. Wholesale and referred sales are never added together.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Wholesale pricing rules</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {rules.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Min qty</TableHead>
                  <TableHead className="text-right">Unit price</TableHead>
                  <TableHead className="text-right"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.product.name}</TableCell>
                    <TableCell className="text-right">{r.minQty}+</TableCell>
                    <TableCell className="text-right">
                      {formatMoney(r.unitPriceCents)}
                    </TableCell>
                    <TableCell className="text-right">
                      <ActionButton
                        action={deletePricingRule.bind(null, r.id)}
                        variant="ghost"
                        confirmText="Delete this pricing rule?"
                        successText="Rule deleted"
                      >
                        Remove
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <PricingRuleForm
            partnerId={partner.id}
            products={productList.map((p) => ({ id: p.id, name: p.name }))}
          />
          {partner.user ? (
            <p className="text-xs text-muted-foreground">
              Referral link for this partner:{" "}
              <code className="rounded bg-background px-1.5 py-0.5">
                /accounts?ref={partner.id}
              </code>{" "}
             , students who buy through it are attributed for commission.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              No referral link: this partner has no contact email, so no referral access or commission.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Wholesale payment links</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {partner.status === "approved" ? (
            <WholesaleLinkForm {...linkForm} partnerId={partner.id} />
          ) : (
            <p className="text-sm text-muted-foreground">Payment links can only be made for an approved partner.</p>
          )}
          {linkOrders.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {linkOrders.map((l) => (
                  <TableRow key={l.bulkSaleId}>
                    <TableCell>
                      <Link href={`/admin/allocations/bulk/${l.bulkSaleId}`} className="font-mono text-brand-gold hover:underline">
                        {l.orderCode}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {l.quantity}× {l.productName} at {formatMoney(l.unitPriceCents)}
                    </TableCell>
                    <TableCell className="text-right">{formatMoney(l.totalCents)}</TableCell>
                    <TableCell>
                      {STATUS_LABEL[l.status]}
                      {l.status === "paid" && l.paidAt ? ` ${formatDate(l.paidAt)}` : ""}
                      {l.status === "paid" && l.reviewOpen ? ", needs a look" : ""}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(l.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      {l.status === "unpaid" && <CopyLinkButton url={`${env.APP_URL}${payPath(l.token)}`} variant="ghost" />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="text-xs text-muted-foreground">
            Paid payment link orders count as wholesale purchases above. They are not site orders, so they are not listed under Site orders below and earn no commission.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Site orders</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Product</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Payment</TableHead>
                <TableHead>Placed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {partnerOrders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>
                    <Link
                      href={`/admin/orders/${o.orderCode}`}
                      className="font-mono text-brand-gold hover:underline"
                    >
                      {o.orderCode}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {o.quantity}× {o.product.tierLabel}
                  </TableCell>
                  <TableCell>{SOURCE_LABEL[o.source] ?? o.source}</TableCell>
                  <TableCell className="text-right">
                    {formatMoney(o.totalCents)}
                  </TableCell>
                  <TableCell className="capitalize text-muted-foreground">{o.paymentStatus}</TableCell>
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
