import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { partnerVolumes } from "@/lib/db/queries/reporting";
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
  const partners = await partnerVolumes();

  return (
    <div className="space-y-6">
      <PageHeader marker="partners" title="Partners" description={<>Coaches who buy at partner prices. Volume here counts site orders only; payment links are on <Link href="/admin/orders?type=link" className="underline">Orders</Link>.</>} />
      <div className="flex justify-center">
        <CreatePartnerForm defaultOpen={create === "partner"} />
      </div>
      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Partner</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
                <TableHead className="text-right">Volume</TableHead>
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
                  <TableCell className="text-right">{Number(p.orderCount)}</TableCell>
                  <TableCell className="text-right">{Number(p.accountsSold)}</TableCell>
                  <TableCell className="text-right font-medium text-brand-gold">
                    {formatMoney(Number(p.revenueCents))}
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
