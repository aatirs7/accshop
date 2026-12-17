import { availableStock } from "@/lib/inventory/store";
import Link from "next/link";
import { and, asc, count, desc, eq, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { ArrowRight } from "lucide-react";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import {
  affiliateCommissions,
  bulkInquiries,
  dailyFulfillments,
  dailyTasks,
  orders,
  partnerApplications,
  products,
  stockAccounts,
  supportDrafts,
  supportTickets,
  users,
  warrantyClaims,
} from "@/lib/db/schema";
import { demoUserIds } from "@/lib/db/queries/demo-exclusion";
import { formatMoney } from "@/lib/format";
import { MetricCard } from "@/components/crm/metric-card";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Operations" };

const DAY = 86_400_000;
const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
/** Milliseconds since a moment (0 when missing). */
const since = (d: Date | null | undefined) => (d ? Date.now() - d.getTime() : 0);
const age = (d: Date | null) => {
  if (!d) return "";
  const h = Math.floor((Date.now() - d.getTime()) / 3_600_000);
  return h < 48 ? `${Math.max(h, 0)}h` : `${Math.floor(h / 24)} days`;
};

/**
 * Operations: everything that needs the owner today, in one place. Built
 * from the same queues as the Orders, Claims, Affiliates and Daily Ops pages
 * (demo orders excluded, like Orders), so the counts always agree.
 */
export default async function OperationsPage() {
  await requireAdminPage();
  const demoIds = await demoUserIds();
  const notDemo = demoIds.length ? notInArray(orders.userId, demoIds) : undefined;
  const today = nyToday();

  const [payments, undelivered, claims, commissions, apps, inquiries, tasks, chase, stock, botQueue, toReview] = await Promise.all([
    db
      .select({ o: orders, email: users.email, name: users.name })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .where(and(inArray(orders.paymentMethod, ["zelle", "paypal", "venmo", "cashapp"]), eq(orders.paymentStatus, "pending"), notDemo))
      .orderBy(asc(orders.createdAt)),
    db
      .select({ o: orders, email: users.email, name: users.name, product: products.name })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .innerJoin(products, eq(products.id, orders.productId))
      .where(and(eq(orders.paymentStatus, "paid"), ne(orders.fulfillmentStatus, "delivered"), notDemo))
      .orderBy(asc(orders.paidAt)),
    db
      .select({ c: warrantyClaims, code: orders.orderCode, email: users.email, name: users.name })
      .from(warrantyClaims)
      .innerJoin(orders, eq(orders.id, warrantyClaims.orderId))
      .innerJoin(users, eq(users.id, warrantyClaims.userId))
      .where(inArray(warrantyClaims.status, ["open", "in_review"]))
      .orderBy(asc(warrantyClaims.createdAt)),
    db
      .select({ status: affiliateCommissions.status, n: count(), cents: sql<number>`coalesce(sum(${affiliateCommissions.amountCents}),0)` })
      .from(affiliateCommissions)
      .where(inArray(affiliateCommissions.status, ["pending", "accrued", "approved"]))
      .groupBy(affiliateCommissions.status),
    db.select().from(partnerApplications).where(inArray(partnerApplications.status, ["new", "in_review"])).orderBy(desc(partnerApplications.createdAt)),
    db.select().from(bulkInquiries).where(eq(bulkInquiries.status, "new")).orderBy(desc(bulkInquiries.createdAt)),
    db.select().from(dailyTasks).where(and(eq(dailyTasks.opDate, today), eq(dailyTasks.done, false))).orderBy(asc(dailyTasks.sortOrder)),
    db
      .select()
      .from(dailyFulfillments)
      .where(and(lte(dailyFulfillments.opDate, today), or(isNull(dailyFulfillments.fulfilledOn), sql`${dailyFulfillments.fulfilledOn} > ${today}`)))
      .orderBy(asc(dailyFulfillments.opDate)),
    db.select({ n: count() }).from(stockAccounts).where(availableStock),
    db
      .select({ d: supportDrafts, name: supportTickets.name, opener: supportTickets.openerName })
      .from(supportDrafts)
      .innerJoin(supportTickets, eq(supportTickets.id, supportDrafts.ticketId))
      .where(eq(supportDrafts.status, "pending"))
      .orderBy(desc(supportDrafts.escalate), asc(supportDrafts.createdAt)),
    db
      .select({ n: count() })
      .from(stockAccounts)
      .where(and(eq(stockAccounts.used, false), inArray(stockAccounts.reviewStatus, ["pending", "legacy_unverified"]))),
  ]);

  const toApprove = commissions.filter((c) => c.status === "pending" || c.status === "accrued");
  const owed = commissions.filter((c) => c.status === "approved");
  const sumN = (rows: typeof commissions) => rows.reduce((s, r) => s + Number(r.n), 0);
  const sumC = (rows: typeof commissions) => rows.reduce((s, r) => s + Number(r.cents), 0);
  const late = undelivered.filter((u) => since(u.o.paidAt) > 5 * 3_600_000);
  const inStock = Number(stock[0]?.n ?? 0);
  const stockToReview = Number(toReview[0]?.n ?? 0);
  const total = payments.length + undelivered.length + claims.length + sumN(toApprove) + apps.length + inquiries.length + tasks.length + chase.length + botQueue.length;

  return (
    <div className="space-y-8">
      <PageHeader
        marker="operations"
        title="Operations"
        description={total ? "Everything that needs you today, oldest first. Tap a row to deal with it." : "All clear. Nothing needs you right now."}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard label="Payments to confirm" value={payments.length} sub={payments.length ? `oldest ${age(payments[0].o.createdAt)}` : "none waiting"} tone={payments.length ? "text-brand-warning" : undefined} />
        <MetricCard label="Paid, not delivered" value={undelivered.length} sub={late.length ? `${late.length} past 5 hours` : "none late"} tone={late.length ? "text-brand-warning" : undefined} />
        <MetricCard accent="violet" label="Open warranty claims" value={claims.length} sub={claims.length ? `oldest ${age(claims[0].c.createdAt)}` : "none open"} />
        <MetricCard label="Accounts in stock" value={inStock} sub={stockToReview ? `${stockToReview} waiting for review` : inStock ? "approved, ready to hand out" : "add stock from a supplier"} tone={inStock ? undefined : "text-brand-warning"} accent={inStock ? "success" : "warning"} />
      </div>

      <Section title="discord tickets" href="/admin/support" empty="No bot replies waiting and no tickets that need you." count={botQueue.length}>
        {botQueue.map((r) => (
          <Row
            key={r.d.id}
            href={`/admin/support/${r.d.ticketId}`}
            who={r.opener || r.name}
            detail={r.d.escalate ? (r.d.reason ?? "needs you") : "bot reply to approve"}
            age={age(r.d.createdAt)}
            warn={r.d.escalate}
          />
        ))}
      </Section>

      <Section title="payments to confirm" href="/admin/orders" empty="No app payments waiting to be confirmed." count={payments.length}>
        {payments.map((r) => (
          <Row key={r.o.id} href={`/admin/orders/${r.o.orderCode}`} code={r.o.orderCode} who={r.name || r.email} detail={`${formatMoney(r.o.totalCents)} by ${r.o.paymentMethod}`} age={age(r.o.createdAt)} warn={since(r.o.createdAt) > DAY} />
        ))}
      </Section>

      <Section title="paid, not delivered" href="/admin/orders" empty="Every paid order is delivered." count={undelivered.length}>
        {undelivered.map((r) => (
          <Row
            key={r.o.id}
            href={`/admin/orders/${r.o.orderCode}`}
            code={r.o.orderCode}
            who={r.name || r.email}
            detail={`${r.o.quantity}x ${r.product} · ${r.o.fulfillmentStatus.replace("_", " ")}`}
            age={`paid ${age(r.o.paidAt)} ago`}
            warn={since(r.o.paidAt) > 5 * 3_600_000}
          />
        ))}
      </Section>

      <Section title="warranty claims" href="/admin/claims" empty="No open warranty claims." count={claims.length}>
        {claims.map((r) => (
          <Row key={r.c.id} href="/admin/claims" code={r.code} who={r.name || r.email} detail={r.c.reason.slice(0, 80)} age={age(r.c.createdAt)} warn={since(r.c.createdAt) > DAY} />
        ))}
      </Section>

      <Section title="affiliate commissions" href="/admin/affiliates" empty="No commissions to approve or pay." count={sumN(toApprove) + sumN(owed)}>
        {sumN(toApprove) > 0 && <Row href="/admin/affiliates" who={`${sumN(toApprove)} to approve`} detail={formatMoney(sumC(toApprove))} />}
        {sumN(owed) > 0 && <Row href="/admin/affiliates" who={`${sumN(owed)} approved, not paid yet`} detail={formatMoney(sumC(owed))} />}
      </Section>

      <Section title="today in daily ops" href="/admin/daily-operations" empty="No open tasks or fulfillments to chase today." count={tasks.length + chase.length}>
        {tasks.map((t) => (
          <Row key={t.id} href="/admin/daily-operations" who={t.description} detail={t.priority ? `${t.priority} priority` : "task"} />
        ))}
        {chase.map((f) => (
          <Row key={f.id} href="/admin/daily-operations" who={f.customerName} detail={`${f.quantity ? `${f.quantity}x ` : ""}${f.item}`} age={f.opDate < today ? `since ${f.opDate}` : "today"} warn={f.opDate < today} />
        ))}
      </Section>

      <Section title="applications and inquiries" href="/admin/applications" empty="No new partner applications or bulk inquiries." count={apps.length + inquiries.length}>
        {apps.slice(0, 5).map((a) => (
          <Row key={a.id} href="/admin/applications" who={a.name} detail={`partner application · ${a.tiktokHandle}`} age={age(a.createdAt)} />
        ))}
        {apps.length > 5 && <Row href="/admin/applications" who={`${apps.length - 5} more applications`} detail="open Applications to review them" />}
        {inquiries.slice(0, 5).map((i) => (
          <Row key={i.id} href="/admin/inquiries" who={i.name} detail={`bulk inquiry${i.quantityInterest ? ` · ${i.quantityInterest}` : ""}`} age={age(i.createdAt)} />
        ))}
      </Section>
    </div>
  );
}

function Section({ title, href, empty, count: n, children }: { title: string; href: string; empty: string; count: number; children: React.ReactNode }) {
  return (
    <section className="mx-auto max-w-4xl space-y-2">
      <div className="flex items-center justify-between px-1">
        <SectionLabel>{title}</SectionLabel>
        <Link href={href} className="flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground hover:text-foreground">
          {n > 0 && <span className="tabular-nums">{n}</span>}
          open <ArrowRight className="size-3" />
        </Link>
      </div>
      {n === 0 ? (
        <p className="rounded-xl border border-dashed py-5 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">{children}</div>
      )}
    </section>
  );
}

function Row({ href, code, who, detail, age: when, warn }: { href: string; code?: string; who: string; detail?: string; age?: string; warn?: boolean }) {
  return (
    <Link href={href} className="flex items-center gap-3 border-b border-border/50 px-4 py-3 text-sm transition-colors last:border-0 hover:bg-muted/40">
      <span className={cn("size-2 shrink-0 rounded-full", warn ? "bg-brand-warning" : "bg-primary/60")} aria-hidden />
      <span className="min-w-0 flex-1">
        {code && <span className="mr-2 font-mono text-xs text-muted-foreground">{code}</span>}
        <span className="font-medium">{who}</span>
        {detail && <span className="ml-2 text-muted-foreground">{detail}</span>}
      </span>
      {when && <span className={cn("shrink-0 font-mono text-xs", warn ? "text-brand-warning" : "text-muted-foreground")}>{when}</span>}
    </Link>
  );
}
