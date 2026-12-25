import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { orders } from "@/lib/db/schema";
import { requireUser } from "@/lib/auth-helpers";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { StageBadge } from "@/components/dashboard/status-badges";

export const metadata = { title: "My orders" };

/** Every order made with the signed-in email, newest first. Each one opens its own page. */
export default async function OrdersPage() {
  const user = await requireUser();
  const rows = await db.query.orders.findMany({
    where: eq(orders.userId, user.id),
    with: { product: { columns: { name: true } } },
    orderBy: desc(orders.createdAt),
    limit: 200,
  });

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-center font-display text-3xl font-medium">My orders</h1>
      <p className="mt-1 text-center text-sm text-muted-foreground">Orders made with {user.email}</p>
      {rows.length === 0 ? (
        <div className="mt-8 rounded-xl border border-dashed border-border/70 p-8 text-center">
          <p className="text-sm text-muted-foreground">No orders with this email yet. If you used a different one, sign in with that.</p>
          <Button asChild className="mt-4">
            <Link href="/accounts">See accounts</Link>
          </Button>
        </div>
      ) : (
        <ul className="mt-8 space-y-3">
          {rows.map((o) => (
            <li key={o.id}>
              <Link
                href={`/dashboard/orders/${o.orderCode}`}
                className="flex flex-col items-center gap-2 rounded-xl border border-border/60 bg-card/60 p-5 text-center transition-colors hover:border-brand-gold/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold/60"
              >
                <span className="font-mono text-sm tracking-[0.1em] text-brand-gold">{o.orderCode}</span>
                <span className="font-medium">
                  {o.quantity} x {o.product.name}
                </span>
                <span className="text-sm text-muted-foreground">
                  {formatDate(o.createdAt)}, {formatMoney(o.totalCents)}
                </span>
                <StageBadge order={o} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
