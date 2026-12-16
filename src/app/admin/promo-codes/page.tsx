import { requireAdminPage } from "@/lib/auth-helpers";
import { and, count, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { allPromoCodes } from "@/lib/promo-status";
import { setPromoCodeActive } from "@/actions/admin/promo-codes";
import { ActionButton } from "@/components/admin/action-button";
import { PromoCodeForm } from "@/components/admin/promo-code-form";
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

export const metadata = { title: "Promo codes" };

export default async function PromoCodesPage() {
  await requireAdminPage();
  const [all, uses] = await Promise.all([
    allPromoCodes(),
    db
      .select({ code: orders.discountCode, n: count() })
      .from(orders)
      .where(and(isNotNull(orders.discountCode), eq(orders.paymentStatus, "paid")))
      .groupBy(orders.discountCode),
  ]);
  const usedBy = new Map(uses.map((u) => [u.code, u.n]));
  const codes = all.sort((a, b) => a.cents - b.cents || a.code.localeCompare(b.code));
  const onCount = codes.filter((c) => c.active).length;

  return (
    <div className="space-y-8">
      <PageHeader marker="promo codes" title="Promo codes" description={<>Make a new code any time and it works at checkout right away. Turn a code off and it stops working; turn it back on any time.</>} />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">New promo code</CardTitle>
        </CardHeader>
        <CardContent>
          <PromoCodeForm />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {onCount} of {codes.length} codes on
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead className="text-right">Takes off</TableHead>
                <TableHead className="text-right">Paid orders</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Switch</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {codes.map(({ code, cents, active: on }) => {
                return (
                  <TableRow key={code}>
                    <TableCell className="font-mono text-brand-gold">{code}</TableCell>
                    <TableCell className="text-right font-medium">{formatMoney(cents)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">{usedBy.get(code) ?? 0}</TableCell>
                    <TableCell>
                      {on ? (
                        <Badge variant="outline" className="border-brand-success/40 text-brand-success">On</Badge>
                      ) : (
                        <Badge variant="outline" className="text-muted-foreground">Off</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <ActionButton
                        action={setPromoCodeActive.bind(null, code, !on)}
                        variant={on ? "outline" : "default"}
                        successText={on ? `${code} is off` : `${code} is on`}
                      >
                        {on ? "Turn off" : "Turn on"}
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
