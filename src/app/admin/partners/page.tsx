import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { db } from "@/lib/db";
import { partnerVolumes } from "@/lib/db/queries/reporting";
import { partnerAttribution } from "@/lib/partners/attribution";
import { formatMoney } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/crm/page-header";
import { CreatePartnerForm } from "@/components/admin/create-partner-form";

export default async function AdminPartnersPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  await requireAdminPage();
  const { new: create } = await searchParams;
  // Who is listed (demo partners hidden) comes from the existing query; the
  // figures come from the canonical Orders rows with the partner id on them.
  const list = await partnerVolumes();
  const totals = await partnerAttribution(db, list.map((p) => p.partnerId));
  const partners = list
    .map((p) => ({ ...p, t: totals.get(p.partnerId)! }))
    .sort((a, b) => b.t.wholesale.paid.cents - a.t.wholesale.paid.cents || b.t.referred.paid.cents - a.t.referred.paid.cents);

  return (
    <div className="space-y-6">
      <PageHeader marker="partners" title="Partners" description={<>Wholesale is what each partner paid for themselves: payment links and site orders from their own login. Referred is what their students bought. Only paid orders count. <Link href="/admin/partners/review" className="underline">Older records to check</Link>, <Link href="/admin/partners/historical" className="underline">old delivery sheet, dry run</Link>, <Link href="/admin/partners/archive" className="underline">delivery archive</Link></>} />
      <div className="flex justify-center">
        <CreatePartnerForm defaultOpen={create === "partner"} />
      </div>
      <ul className="space-y-3 sm:hidden">
        {partners.map((p) => (
          <li key={p.partnerId}>
            <Link href={`/admin/partners/${p.partnerId}`} className="block rounded-xl border border-border/60 bg-card/60 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">{p.businessName}</span>
                {p.status !== "approved" && <span className="text-xs text-destructive">{p.status}</span>}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Wholesale paid</dt>
                  <dd className="text-brand-gold">{formatMoney(p.t.wholesale.paid.cents)}, {p.t.wholesale.paid.accounts} accounts</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">To deliver</dt>
                  <dd className={p.t.wholesale.toDeliver ? "text-brand-warning" : ""}>{p.t.wholesale.toDeliver}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Awaiting payment</dt>
                  <dd>{p.t.wholesale.unpaid.orders ? formatMoney(p.t.wholesale.unpaid.cents) : "none"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Referred sales</dt>
                  <dd>{formatMoney(p.t.referred.paid.cents)}</dd>
                </div>
              </dl>
            </Link>
          </li>
        ))}
      </ul>
      <Card className="hidden sm:block">
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Partner</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Wholesale paid</TableHead>
                <TableHead className="text-right">Wholesale accounts</TableHead>
                <TableHead className="text-right">To deliver</TableHead>
                <TableHead className="text-right">Awaiting payment</TableHead>
                <TableHead className="text-right">Referred sales</TableHead>
                <TableHead className="text-right">Commission owed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {partners.map((p) => (
                <TableRow key={p.partnerId}>
                  <TableCell>
                    <Link
                      href={`/admin/partners/${p.partnerId}`}
                      className="font-medium hover:underline"
                    >
                      {p.businessName}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={
                        p.status === "approved"
                          ? "border-brand-success/50 text-brand-success"
                          : "border-destructive/50 text-destructive"
                      }
                    >
                      {p.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-medium text-brand-gold">
                    {formatMoney(p.t.wholesale.paid.cents)}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {p.t.wholesale.paid.orders} {p.t.wholesale.paid.orders === 1 ? "order" : "orders"}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">{p.t.wholesale.paid.accounts}</TableCell>
                  <TableCell className={p.t.wholesale.toDeliver ? "text-right text-brand-warning" : "text-right text-muted-foreground"}>
                    {p.t.wholesale.toDeliver}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">
                    {p.t.wholesale.unpaid.orders ? `${formatMoney(p.t.wholesale.unpaid.cents)}, ${p.t.wholesale.unpaid.accounts} accounts` : "none"}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatMoney(p.t.referred.paid.cents)}
                    <span className="block text-xs text-muted-foreground">{p.t.referred.paid.accounts} accounts</span>
                  </TableCell>
                  <TableCell className="text-right">{formatMoney(p.t.commission.owedCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
