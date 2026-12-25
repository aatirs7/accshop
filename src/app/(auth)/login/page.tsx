import Link from "next/link";
import { redirect } from "next/navigation";
import { signIn } from "@/lib/auth";
import { emailConfigured } from "@/lib/email/resend";
import { env } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>;
}) {
  const { callbackUrl } = await searchParams;

  // Without email there is no link to wait for, so the form is not offered.
  const canSend = env.NODE_ENV !== "production" || emailConfigured("sign_in");

  async function sendLink(formData: FormData) {
    "use server";
    const email = String(formData.get("email") ?? "")
      .trim()
      .toLowerCase();
    if (!email || !email.includes("@")) redirect("/login?error=invalid");
    await signIn("resend", {
      email,
      redirect: false,
      redirectTo: callbackUrl || "/dashboard",
    });
    redirect("/login/check-email");
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link
            href="/"
            className="font-display text-xl font-bold tracking-[0.2em] text-brand-gold"
          >
            ACCSHOPP
          </Link>
          <CardTitle className="mt-4 text-2xl">Sign in</CardTitle>
          <CardDescription>
            {canSend
              ? "Enter the email you ordered with, or your partner email. We send a one-time sign-in link, no password needed."
              : "Sign-in links are not available right now."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canSend ? (
          <form action={sendLink} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                required
                placeholder="you@example.com"
                autoComplete="email"
              />
            </div>
            <Button type="submit" className="w-full">
              Send sign-in link
            </Button>
          </form>
          ) : (
            <p className="text-center text-sm text-muted-foreground">
              Email{" "}
              <a href={`mailto:${env.SUPPORT_EMAIL}`} className="text-brand-gold underline">
                {env.SUPPORT_EMAIL}
              </a>{" "}
              and we will help you.
            </p>
          )}
          <div className="mt-6 rounded-lg border border-border/60 bg-brand-raised/40 p-3 text-center text-xs text-muted-foreground">
            Just placed an order? You don&apos;t need to sign in. We email you when it is ready. For a warranty claim, use your{" "}
            <Link href="/warranty" className="underline">
              order code and email
            </Link>
            .
          </div>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Not a partner yet?{" "}
            <Link href="/partners" className="text-brand-gold underline">
              Apply here
            </Link>
          </p>
          <p className="mt-3 text-center text-sm text-muted-foreground">
            Staff?{" "}
            <Link href="/admin" className="text-brand-gold underline">
              Sign in with a password
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
