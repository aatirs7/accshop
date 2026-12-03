import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, JetBrains_Mono } from "next/font/google";
import { auth, signOut } from "@/lib/auth";
import { env } from "@/lib/env";
import { AdminLoginForm } from "@/components/admin/admin-login-form";
import { AdminPwaRegistrar } from "@/components/admin/admin-pwa-registrar";
import { AdminPushToggle } from "@/components/admin/admin-push-toggle";
import { SaleChime } from "@/components/admin/sale-chime";
import { Card, CardContent } from "@/components/ui/card";
import { AppNav } from "@/components/crm/app-nav";
import { CrmBody } from "@/components/crm/crm-theme";
import { crmThemeScript } from "@/components/crm/crm-theme-script";
import { AssistantWidget } from "@/components/crm/ask/assistant-widget";
import { WhatsNew } from "@/components/crm/whats-new";

/* The CRM's own type: Bricolage for headings, JetBrains Mono for labels and
   numbers. Applied to <body> only while the admin is open. */
const display = Bricolage_Grotesque({ variable: "--crm-font-display", subsets: ["latin"] });
const code = JetBrains_Mono({ variable: "--crm-font-code", subsets: ["latin"] });
const fontClasses = `${display.variable} ${code.variable}`;

export const metadata: Metadata = {
  title: "ACCSHOPP CRM",
  manifest: "/admin-manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "ACCSHOPP CRM",
  },
  icons: {
    icon: [{ url: "/admin/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/admin/apple-icon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9fb" },
    { media: "(prefers-color-scheme: dark)", color: "#14161c" },
  ],
  viewportFit: "cover",
};

/** Sets the CRM theme on <body> before the first paint. */
function ThemeBoot() {
  return <script dangerouslySetInnerHTML={{ __html: crmThemeScript(fontClasses) }} />;
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();

  // Not signed in as an admin: show the login screen right here at /admin.
  if (session?.user?.role !== "admin") {
    return (
      <>
        <ThemeBoot />
        <CrmBody fontClasses={fontClasses} />
        <AdminPwaRegistrar />
        <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col items-center justify-center gap-6 px-5 py-10">
          <div className="flex flex-col items-center gap-2 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/admin/icon-192.png" alt="" width={48} height={48} className="size-12 rounded-xl shadow-sm" />
            <h1 className="font-display text-2xl font-semibold tracking-tight">ACCSHOPP CRM</h1>
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Sign in to the admin</p>
          </div>
          <Card className="w-full">
            <CardContent className="py-6">
              <AdminLoginForm />
            </CardContent>
          </Card>
        </main>
      </>
    );
  }

  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/admin" });
  }

  return (
    <>
      <ThemeBoot />
      <CrmBody fontClasses={fontClasses} />
      <AdminPwaRegistrar />
      <SaleChime />
      <AppNav
        pages={{ ask: true, operations: false }}
        signOutAction={doSignOut}
        extra={env.VAPID_PUBLIC_KEY ? <AdminPushToggle vapidPublicKey={env.VAPID_PUBLIC_KEY} /> : null}
      />
      <WhatsNew aiOn={!!env.ANTHROPIC_API_KEY} />
      <main className="mx-auto w-full max-w-[76rem] flex-1 space-y-8 px-5 py-8 md:py-10">{children}</main>
      <AssistantWidget aiOn={!!env.ANTHROPIC_API_KEY} />
    </>
  );
}
