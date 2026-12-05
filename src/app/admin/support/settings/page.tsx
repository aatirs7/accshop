import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { supportServers } from "@/lib/db/schema";
import { PageHeader, SectionLabel } from "@/components/crm/page-header";
import { ServerSetup, SyncServersButton } from "@/components/crm/support/support-controls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bot settings" };

export default async function SupportSettingsPage() {
  await requireAdminPage();
  const servers = await db.select().from(supportServers).orderBy(supportServers.createdAt);
  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/support", label: "Support bot" }}
        marker="settings"
        title="Bot settings"
        description="Which Discord servers the bot works in, which ticket channels it may read, and who counts as your team."
        action={<SyncServersButton />}
      />
      {servers.length === 0 && <p className="mx-auto max-w-xl rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">No servers yet.</p>}
      {servers.map((s) => (
        <section key={s.id} className="mx-auto max-w-3xl space-y-2">
          <SectionLabel>
            {s.name} · {s.mode === "off" ? "off" : s.mode === "draft" ? "drafts" : "auto"}
          </SectionLabel>
          <div className="rounded-xl border bg-card p-4">
            <ServerSetup serverId={s.id} guildId={s.guildId} categories={s.ticketCategoryIds} staffRoles={s.staffRoleIds} prefix={s.ticketPrefix} />
          </div>
        </section>
      ))}
    </div>
  );
}
