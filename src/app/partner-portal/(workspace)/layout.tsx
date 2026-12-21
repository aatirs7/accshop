import Link from "next/link";
import { portalSignOut } from "@/actions/portal";
import { requirePortalMember } from "@/lib/portal/gate";
import { Button } from "@/components/ui/button";

/**
 * Shell for signed-in portal members. Each page also calls
 * requirePortalMember() itself before reading anything: a layout check alone
 * would still let the page render and ship its data.
 */
export default async function PortalWorkspaceLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requirePortalMember();
  return (
    <>
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/partner-portal" className="font-display text-lg font-bold tracking-[0.25em] text-brand-gold">
              ACCSHOPP
            </Link>
            <span className="truncate text-sm text-muted-foreground">{viewer.businessName}</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-muted-foreground sm:inline">{viewer.displayName}</span>
            <form action={portalSignOut}>
              <Button variant="ghost" size="sm" type="submit">
                Sign out
              </Button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">{children}</main>
    </>
  );
}
