import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { requirePortalMember } from "@/lib/portal/gate";
import { portalActivity, portalTeam } from "@/lib/portal/queries";
import { ownDevices } from "@/lib/portal/sessions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RevokeDeviceButton } from "@/components/portal/revoke-device-button";

export default async function PortalHomePage() {
  const viewer = await requirePortalMember();
  const [team, devices, activity] = await Promise.all([
    portalTeam(db, viewer),
    ownDevices(db, viewer),
    portalActivity(db, viewer, 30),
  ]);
  const when = (d: Date) =>
    d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <div className="space-y-8">
      <div className="text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Partner portal</p>
        <h1 className="mt-2 font-display text-3xl font-medium sm:text-4xl">{viewer.businessName}</h1>
        <p className="mt-2 text-sm text-muted-foreground">Signed in as {viewer.displayName}. Every member of your team sees the same things here.</p>
      </div>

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
            <p className="mt-3 text-xs text-muted-foreground">Only ACCSHOP adds or removes members. Ask ACCSHOP if someone should join or leave.</p>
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

      <p className="text-center text-sm text-muted-foreground">Your orders, accounts and warranty will appear here next.</p>
    </div>
  );
}
