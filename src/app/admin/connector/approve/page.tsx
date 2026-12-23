import { auth } from "@/lib/auth";
import { PARAMS, checkRequest, isOwner, type Params } from "@/lib/connector/store";
import { urls } from "@/lib/connector/urls";
import { db } from "@/lib/db";
import { ApproveForm } from "@/components/admin/connector";
import { PageHeader } from "@/components/crm/page-header";
import { Card, CardContent } from "@/components/ui/card";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect an app", robots: { index: false } };

/** Where ChatGPT sends the owner to say yes or no. */
export default async function ApprovePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth();
  // The admin layout shows the sign-in form here. A redirect would lose what the app asked for.
  if (session?.user?.role !== "admin") return null;
  const q = await searchParams;
  const params = Object.fromEntries(Object.entries(PARAMS).map(([k, name]) => [k, typeof q[name] === "string" ? q[name] : ""])) as Params;
  const checked = isOwner({ role: session.user.role, email: session.user.email ?? "" })
    ? await checkRequest(db, params, urls().resource)
    : { problem: "Only the owner account can approve this. Sign out, then sign in with the owner account." };

  return (
    <div className="mx-auto w-full max-w-lg space-y-6">
      <PageHeader marker="chatgpt" title={"app" in checked ? "Connect an app" : "Cannot connect"} />
      <Card>
        <CardContent className="space-y-4 py-6">
          {"problem" in checked ? (
            <p className="text-center text-sm">{checked.problem}</p>
          ) : (
            <>
              <p className="text-center text-sm">
                An app named <span className="font-medium">{checked.app.name}</span> asks to use your purchasing records. After this you go back to{" "}
                <span className="font-medium">{new URL(params.redirectUri).hostname}</span>.
              </p>
              <div className="space-y-1 text-sm">
                <p className="font-medium">It can read</p>
                <p className="text-muted-foreground">Supplier names and prices, purchase orders, deliveries, payments, what is due and what you owe.</p>
              </div>
              <div className="space-y-1 text-sm">
                <p className="font-medium">It can never</p>
                <p className="text-muted-foreground">Move money, see account logins, message anyone, or change commissions or prices. Sales and stock reports, and any other extra, start switched off. You switch each one on yourself in the shop admin.</p>
              </div>
              <ApproveForm params={params} />
              <p className="text-center text-xs text-muted-foreground">Only connect if you started this from ChatGPT yourself. Turn it off any time under More, ChatGPT connection.</p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
