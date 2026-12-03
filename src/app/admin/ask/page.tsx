import Link from "next/link";
import { desc, eq, ilike, or } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { affiliates, orders, products, users } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { formatDate, formatMoney } from "@/lib/format";
import { AskBar, ExampleChips } from "@/components/crm/ask/ask-bar";
import { AiAnswer } from "@/components/crm/ask/ai-answer";
import { SectionLabel } from "@/components/crm/page-header";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ask" };

/** A question gets an AI answer; a code, email or name gets plain matches. */
function isQuestion(q: string): boolean {
  return /\s/.test(q.trim()) || /\?$/.test(q.trim());
}

export default async function AskPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireAdminPage();
  const { q } = await searchParams;
  const query = (q ?? "").trim().slice(0, 500);
  const aiOn = !!env.ANTHROPIC_API_KEY;
  const asking = !!query && aiOn && isQuestion(query);
  const like = `%${query}%`;

  const lookup = !!query && query.length <= 80;
  const [orderRows, customerRows, affiliateRows] = lookup
    ? await Promise.all([
        db
          .select({ o: orders, email: users.email, name: users.name, product: products.name })
          .from(orders)
          .innerJoin(users, eq(users.id, orders.userId))
          .innerJoin(products, eq(products.id, orders.productId))
          .where(or(ilike(orders.orderCode, like), ilike(users.email, like), ilike(users.name, like)))
          .orderBy(desc(orders.createdAt))
          .limit(20),
        db
          .select({ id: users.id, email: users.email, name: users.name, role: users.role })
          .from(users)
          .where(or(ilike(users.email, like), ilike(users.name, like)))
          .limit(12),
        db
          .select({ a: affiliates, name: users.name, email: users.email })
          .from(affiliates)
          .innerJoin(users, eq(users.id, affiliates.userId))
          .where(or(ilike(affiliates.code, like), ilike(affiliates.username, like), ilike(users.name, like), ilike(users.email, like)))
          .limit(12),
      ])
    : [[], [], []];
  const total = orderRows.length + customerRows.length + affiliateRows.length;

  return (
    <div className={cn("mx-auto max-w-3xl space-y-8", !query && "pt-[8vh]")}>
      <div className="space-y-3 text-center">
        <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">{"//"} {aiOn ? "ask the crm" : "search"}</div>
        {!query && (
          <>
            <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">{aiOn ? "Ask anything" : "Find anything"}</h1>
            <p className="mx-auto max-w-lg text-muted-foreground">
              {aiOn
                ? "Ask about sales, orders, customers, affiliates, stock or your day, in plain words. Or type an order code, email or name."
                : "Order codes, customer emails and names, affiliate codes."}
            </p>
          </>
        )}
      </div>

      <AskBar initial={query} aiOn={aiOn} autoFocus={!query} />
      {!query && <ExampleChips aiOn={aiOn} />}

      {asking && <AiAnswer key={query} question={query} />}

      {lookup && (
        <div className="space-y-5">
          {asking && total > 0 && <SectionLabel>matching records</SectionLabel>}
          {total === 0 && !asking && (
            <p className="rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">Nothing matches «{query}».</p>
          )}
          {orderRows.length > 0 && (
            <Group title="orders" count={orderRows.length}>
              {orderRows.map((r) => (
                <Row
                  key={r.o.id}
                  href={`/admin/orders/${r.o.orderCode}`}
                  left={
                    <>
                      <span className="font-mono text-xs text-muted-foreground">{r.o.orderCode}</span> {r.name || r.email}
                    </>
                  }
                  right={`${formatMoney(r.o.totalCents)} · ${r.o.paymentStatus} · ${formatDate(r.o.createdAt)}`}
                />
              ))}
            </Group>
          )}
          {customerRows.length > 0 && (
            <Group title="customers" count={customerRows.length}>
              {customerRows.map((c) => (
                <Row key={c.id} href={`/admin/customers/${c.id}`} left={c.name || c.email} right={c.role} />
              ))}
            </Group>
          )}
          {affiliateRows.length > 0 && (
            <Group title="affiliates" count={affiliateRows.length}>
              {affiliateRows.map((r) => (
                <Row key={r.a.id} href={`/admin/affiliates/${r.a.id}`} left={r.name || r.a.username || r.email} right={`${r.a.code} · ${r.a.status}`} />
              ))}
            </Group>
          )}
        </div>
      )}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between px-1">
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">{title}</span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{count}</span>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">{children}</div>
    </section>
  );
}

function Row({ href, left, right }: { href: string; left: React.ReactNode; right: React.ReactNode }) {
  return (
    <Link href={href} className="flex items-center justify-between gap-3 border-b border-border/50 px-4 py-3 text-sm transition-colors last:border-0 hover:bg-muted/40">
      <span className="font-medium">{left}</span>
      <span className="text-xs text-muted-foreground">{right}</span>
    </Link>
  );
}
