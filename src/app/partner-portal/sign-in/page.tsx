import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { emailCodesAvailable } from "@/lib/portal/config";
import { readPortalToken, requirePortalOn } from "@/lib/portal/gate";
import { resolvePortalSession } from "@/lib/portal/sessions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PortalSignInForm } from "@/components/portal/sign-in-form";

export const metadata = { title: "Partner portal sign in" };

export default async function PortalSignInPage() {
  await requirePortalOn();
  if (await resolvePortalSession(db, await readPortalToken())) redirect("/partner-portal");
  const codes = emailCodesAvailable();

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link href="/" className="font-display text-xl font-bold tracking-[0.2em] text-brand-gold">
            ACCSHOPP
          </Link>
          <CardTitle className="mt-4 text-2xl">Partner portal</CardTitle>
          <CardDescription>
            For approved members of an ACCSHOPP partner. Sign in with your own email. There is no password and no shared login.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {codes ? (
            <PortalSignInForm />
          ) : (
            <p className="rounded-lg border border-border/60 bg-brand-raised/40 p-4 text-center text-sm text-muted-foreground">
              Sign in is not switched on yet. ACCSHOPP will let you know when your portal is ready.
            </p>
          )}
          <p className="mt-6 text-center text-xs text-muted-foreground">
            Only people ACCSHOPP has approved for a partner can sign in. Members cannot invite others.
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
