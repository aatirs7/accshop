import { requireAdminPage } from "@/lib/auth-helpers";
import { GROUPS, GROUP_KEYS } from "@/lib/connector/rules";
import { isOwner, listGrants, recentChanges, switchedOn } from "@/lib/connector/store";
import { urls } from "@/lib/connector/urls";
import { db } from "@/lib/db";
import { ConnectorSwitch, CopyAddress, DisconnectApp, GroupSwitch } from "@/components/admin/connector";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const dynamic = "force-dynamic";
export const metadata = { title: "ChatGPT connection" };

const when = (d: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(d);

const STEPS = [
  "Turn the connection on here.",
  "In ChatGPT's settings, add a custom connector with the address above. ChatGPT may call it an app, and may ask you to turn on developer mode first.",
  "If it asks how to sign in, choose OAuth.",
  "ChatGPT opens this shop. Sign in with the owner account, choose what it may do, and tap Connect.",
  "Ask it something, like: what do I owe each supplier?",
];

export default async function ConnectorPage() {
  const admin = await requireAdminPage();
  if (!isOwner({ role: admin.role, email: admin.email ?? "" })) {
    return (
      <div className="space-y-6">
        <PageHeader marker="chatgpt" title="ChatGPT connection" description="Only the owner account can see and change this. It is set up with the owner's sign-in email." />
      </div>
    );
  }
  const [on, grants, changes] = await Promise.all([switchedOn(db), listGrants(db, new Date()), recentChanges(db)]);

  return (
    <div className="space-y-6">
      <PageHeader
        marker="chatgpt"
        title="ChatGPT connection"
        description="Lets your own ChatGPT read your purchasing records, and prepare entries that you confirm. It cannot move money, message anyone, see account logins, or change commissions or prices. Anything beyond purchasing is off until you switch it on for one app below."
        meta={on ? "On" : "Off"}
      />

      <div className="mx-auto w-full max-w-xl space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">{on ? "The connection is on" : "The connection is off"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ConnectorSwitch on={on} />
            <p className="text-center text-sm text-muted-foreground">
              {on ? "Turning it off stops every app at once. You would connect them again after turning it back on." : "While it is off, nothing can connect or read."}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-center text-base">Address for ChatGPT</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <CopyAddress address={urls().resource} />
            <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
              {STEPS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="text-sm text-muted-foreground">
              Every entry is shown to you first, with totals before and after. Nothing is saved until you say yes, and a preview ends after 10 minutes. What ChatGPT reads is sent to OpenAI. Signing out on all your devices also ends the connection.
            </p>
          </CardContent>
        </Card>

        <SectionLabel>connected apps</SectionLabel>
        {grants.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">Nothing is connected.</p>
        ) : (
          <ul className="space-y-2">
            {grants.map((g) => (
              <li key={g.id} className="rounded-lg border border-border/60">
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate text-sm">{g.appName}</p>
                    <p className="text-xs text-muted-foreground">
                      Connected {when(g.createdAt)}. {g.lastUsedAt ? `Last used ${when(g.lastUsedAt)}.` : "Not used yet."}
                    </p>
                    <Badge variant="outline">{g.write ? "Purchasing: reads and confirmed entries" : "Purchasing: reads only"}</Badge>
                  </div>
                  <div className="shrink-0">
                    <DisconnectApp id={g.id} name={g.appName} />
                  </div>
                </div>
                {GROUP_KEYS.map((k) => (
                  <GroupSwitch key={k} grantId={g.id} group={k} label={GROUPS[k].label} hint={GROUPS[k].hint} on={g.groups.includes(k)} />
                ))}
              </li>
            ))}
          </ul>
        )}

        {grants.length > 0 && (
          <p className="text-center text-sm text-muted-foreground">
            After you switch something on or off, start a new chat in ChatGPT. If it does not see the change, open the connector in ChatGPT&apos;s settings and refresh it.
          </p>
        )}

        <SectionLabel>recent changes</SectionLabel>
        {changes.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="space-y-2">
            {changes.map((c) => (
              <li key={c.id} className="rounded-lg border border-border/60 px-4 py-3 text-center">
                <p className="break-words text-sm">{c.what}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {c.who}
                  {c.app ? ` with ${c.app}` : ""}, {when(c.at)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
