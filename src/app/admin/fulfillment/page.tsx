import Link from "next/link";
import { OrdersTabs } from "@/components/crm/section-tabs";
import { PageHeader } from "@/components/crm/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import type { Line } from "@/lib/fulfillment/plan";
import { fulfillmentView, fulfillmentViewOn, sampleView } from "@/lib/fulfillment/view";

export const dynamic = "force-dynamic";

const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
const STATE: Record<Line["state"], { label: string; tone: string }> = {
  hand_over: { label: "Ready to hand over", tone: "border-brand-success/50 text-brand-success" },
  ready: { label: "Enough stock", tone: "border-brand-success/50 text-brand-success" },
  part: { label: "Part now, part later", tone: "border-brand-warning/50 text-brand-warning" },
  short: { label: "No stock for it", tone: "border-destructive/50 text-destructive" },
  choose: { label: "No product on record", tone: "border-brand-gold/40 text-brand-gold" },
};
function next(l: Line): string {
  const parts = [
    l.held ? `${n(l.held, "account")} on the order, to hand over` : "",
    l.fromStock ? `${l.fromStock} can come from stock` : "",
    l.missing ? `${l.missing} missing` : "",
    l.state === "choose" ? "The record does not say which product, so nothing is planned for it" : "",
  ];
  return `${parts.filter(Boolean).join(", ")}.`;
}
const row = "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 px-4 py-3";
const Section = ({ title, empty, children }: { title: string; empty: string | null; children: React.ReactNode }) => (
  <section className="space-y-3">
    <h2 className="text-center text-sm font-medium">{title}</h2>
    {empty ? <p className="text-center text-sm text-muted-foreground">{empty}</p> : <ul className="space-y-2">{children}</ul>}
  </section>
);
const Name = ({ href, children }: { href: string; children: React.ReactNode }) =>
  href ? (
    <Link href={href} className="inline-flex min-h-11 items-center font-mono text-sm text-brand-gold hover:underline">
      {children}
    </Link>
  ) : (
    <span className="font-mono text-sm">{children}</span>
  );

/** What paid orders are missing, and why. It reads and plans. Assigning, delivering, replacing and refunding stay where they are. */
export default async function FulfillmentPage({ searchParams }: { searchParams: Promise<{ preview?: string }> }) {
  await requireAdminPage();
  const on = fulfillmentViewOn();
  const sample = !on || (await searchParams).preview !== undefined;
  const now = new Date();
  const v = sample ? sampleView(now) : await fulfillmentView(db, now);
  const { plan } = v;
  const cards = [
    { label: "To hand over", value: plan.held, hint: "Stock is already on the order" },
    { label: "Can go now", value: plan.canGo, hint: "Enough checked stock, oldest order first" },
    { label: "Missing", value: plan.missing, hint: `${v.onOrder} on order with suppliers` },
    { label: "Needs a check", value: v.toCheck, hint: "Counts only after you approve it" },
  ];
  return (
    <div className="space-y-8">
      <PageHeader marker="fulfillment" title="What orders are waiting for" description="Only a plan. Nothing here assigns, delivers, replaces or refunds." />
      <OrdersTabs />
      {sample && (
        <p className="rounded-lg border border-brand-gold/40 px-4 py-3 text-center text-sm">
          Preview with invented orders. {on ? "Your real view is on this page without the preview." : "Your own orders appear here once you ask for it to be switched on."}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <Card key={c.label}>
            <CardContent className="space-y-1 pt-6 text-center">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className="text-3xl font-semibold tabular-nums">{c.value}</p>
              <p className="text-xs text-muted-foreground">{c.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Section title="Paid orders, first paid first" empty={plan.lines.length ? null : "Every paid order is delivered."}>
        {plan.lines.map((l) => (
          <li key={l.key} className={row}>
            <div className="min-w-0 space-y-1">
              <Name href={l.href}>{l.ref}</Name>
              <p className="text-sm">
                {l.who}, {n(l.waiting, "account")}
                {l.productId ? `, ${v.names[l.productId] ?? "product removed"}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                {next(l)} Paid {formatDate(l.paidAt)}.
              </p>
            </div>
            <Badge variant="outline" className={STATE[l.state].tone}>
              {STATE[l.state].label}
            </Badge>
          </li>
        ))}
      </Section>

      {plan.products.some((p) => p.missing) && (
        <Section title="Missing by product" empty={null}>
          {plan.products.filter((p) => p.missing).map((p) => (
            <li key={p.productId} className={row}>
              <p className="text-sm">{v.names[p.productId] ?? "A product"}</p>
              <p className="text-sm text-muted-foreground">
                {p.needed} needed, {p.ready} ready, {p.missing} missing
              </p>
            </li>
          ))}
        </Section>
      )}

      <Section title="Supplier orders" empty={v.suppliers.length ? null : "Nothing is on order."}>
        {v.suppliers.map((s) => (
          <li key={s.id} className={row}>
            <div className="min-w-0 space-y-1">
              <Name href={sample ? "" : `/admin/purchasing/${s.id}`}>{s.ref}</Name>
              <p className="text-sm">
                {s.supplier}, {n(s.due, "account")} due
              </p>
              <p className="text-xs text-muted-foreground">{s.expectedOn ? `Expected ${formatDate(new Date(`${s.expectedOn}T12:00:00Z`))}` : "No expected day on the order"}</p>
            </div>
            <Badge variant="outline" className={s.late ? "border-destructive/50 text-destructive" : ""}>
              {s.late ? "Late" : "On order"}
            </Badge>
          </li>
        ))}
      </Section>

      <Section title="Replacement requests" empty={v.claims.length ? null : "No open requests."}>
        {v.claims.map((c) => (
          <li key={c.id} className={row}>
            <div className="min-w-0 space-y-1">
              <Name href={c.href}>{c.ref}</Name>
              <p className="text-sm">{c.product}</p>
              <p className="text-xs text-muted-foreground">
                Asked {formatDate(c.at)}. {c.canReplace ? "Not replaced before. The warranty keeps its first date." : "This account is already a replacement, and the policy is one per account."}
              </p>
            </div>
            <Badge variant="outline" className={c.canReplace ? "border-brand-gold/40 text-brand-gold" : "border-brand-warning/50 text-brand-warning"}>
              You decide
            </Badge>
          </li>
        ))}
      </Section>
    </div>
  );
}
