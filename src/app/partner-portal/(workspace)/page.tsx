import Link from "next/link";
import { db } from "@/lib/db";
import { archiveInPortalOn } from "@/lib/historical/switches";
import { formatDate } from "@/lib/format";
import { requirePortalMember } from "@/lib/portal/gate";
import { portalActivity, portalTeam } from "@/lib/portal/queries";
import { ownDevices } from "@/lib/portal/sessions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RevokeDeviceButton } from "@/components/portal/revoke-device-button";
import { WorkspaceSummary } from "@/components/portal/workspace-summary";
import { OrdersTable, UnitsTable } from "@/components/portal/workspace-tables";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { portalWorkspace } from "@/lib/portal/workspace";
import { brandStyle } from "@/lib/portal/brand";
import { portalCatalog, portalCheckoutOn } from "@/lib/portal/checkout";
import { OrderForm } from "@/components/portal/order-form";
import { ReadyToDistribute } from "@/components/delivery/ready-units";
import { distributionOn } from "@/lib/delivery/config";

export default async function PortalHomePage() {
  const viewer = await requirePortalMember();
  const [team, devices, activity, ws] = await Promise.all([
    portalTeam(db, viewer),
    ownDevices(db, viewer),
    portalActivity(db, viewer, 30),
    portalWorkspace(db, viewer),
  ]);
  const checkout = portalCheckoutOn();
  const distribute = await distributionOn(db);
  const catalog = checkout ? await portalCatalog(db, viewer) : [];
  const iso = (x: Date | null) => (x ? x.toISOString() : null);
  const units = ws.units.map((u) => ({
    ...u,
    receivedAt: iso(u.receivedAt),
    distributedAt: iso(u.distributedAt),
    warrantyEndsAt: iso(u.warrantyEndsAt),
    delivery: u.delivery && { state: u.delivery.state, student: u.delivery.student, claimed: u.delivery.claimedAt !== null },
  }));
  const orders = ws.orders.map((o) => ({ ...o, createdAt: o.createdAt.toISOString(), paidAt: iso(o.paidAt) }));
  const when = (d: Date) =>
    d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <div className="space-y-8" style={brandStyle(ws.brand) as React.CSSProperties}>
      <div className="text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Partner portal</p>
        <h1 className="mt-2 font-display text-3xl font-medium text-brand-gold sm:text-4xl">{ws.brand.displayName}</h1>
        <p className="mt-2 text-sm text-muted-foreground">Signed in as {viewer.displayName}. Every member of your team sees the same things here.</p>
      </div>

      <WorkspaceSummary summary={ws.summary} />
      {ws.summary.awaitingPayment > 0 && (
        <p className="text-center text-sm text-brand-warning">
          {ws.summary.awaitingPayment} {ws.summary.awaitingPayment === 1 ? "order is" : "orders are"} awaiting payment. Open Orders to pay.
        </p>
      )}

      <Tabs defaultValue="units">
        <TabsList className="mx-auto">
          <TabsTrigger value="units">Units</TabsTrigger>
          <TabsTrigger value="orders">Orders</TabsTrigger>
          {checkout && <TabsTrigger value="new">New order</TabsTrigger>}
          <TabsTrigger value="team">Team</TabsTrigger>
        </TabsList>
        <TabsContent value="units" className="mt-4">
          {distribute && <ReadyToDistribute units={units} />}
          <UnitsTable units={units} distribute={distribute} />
          <p className="mt-3 text-xs text-muted-foreground">
            Received is the day ACCSHOPP handed the unit over to you. Each unit&apos;s 14 day warranty starts then, and a replacement keeps the original end date.
          </p>
        </TabsContent>
        <TabsContent value="orders" className="mt-4">
          <OrdersTable orders={orders} />
        </TabsContent>
        {checkout && (
          <TabsContent value="new" className="mt-4">
            <OrderForm items={catalog} />
          </TabsContent>
        )}
        <TabsContent value="team" className="mt-4 space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your team</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border/60">
              {team.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <span className="font-medium">
                    {m.displayName}
                    {m.you && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">Joined {formatDate(m.addedAt)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">Only ACCSHOPP adds or removes members. Ask ACCSHOPP if someone should join or leave.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your signed-in devices</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border/60">
              {devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <span>
                    <span className="font-medium">{d.deviceLabel}</span>
                    {d.current && (
                      <Badge variant="outline" className="ml-2 border-brand-success/50 text-brand-success">
                        This device
                      </Badge>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {d.trusted ? "Trusted" : "Not trusted"}, last used {when(d.lastSeenAt)}, signs out by {formatDate(d.expiresAt)}
                    </span>
                  </span>
                  {!d.current && <RevokeDeviceButton sessionId={d.id} />}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">Only you see your own devices. Sign out any you do not recognize.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Team activity</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {activity.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 text-sm">
                  <span>
                    <span className="font-medium">{a.actor}</span>
                    <span className="text-muted-foreground">: {a.what}{a.subject ? `, ${a.subject}` : ""}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{when(a.when)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

        </TabsContent>
      </Tabs>
      {archiveInPortalOn() && (
        <p className="text-center text-sm">
          <Link href="/partner-portal/archive" className="inline-flex min-h-11 items-center text-brand-gold underline-offset-4 hover:underline">
            Past deliveries
          </Link>
        </p>
      )}
    </div>
  );
}
