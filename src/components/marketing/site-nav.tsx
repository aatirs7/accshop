import Link from "next/link";
import { auth } from "@/lib/auth";
import { MobileMenu } from "@/components/marketing/mobile-menu";
import { Button } from "@/components/ui/button";

const links = [
  { href: "/accounts", label: "Accounts" },
  { href: "/testimonials", label: "Testimonials" },
  { href: "/bulk", label: "Wholesale" },
  { href: "/partners", label: "Partners" },
  { href: "/affiliates", label: "Affiliates" },
  { href: "/warranty", label: "Warranty" },
  { href: "/contact", label: "Contact" },
];

export async function SiteNav() {
  const session = await auth();
  return (
    <header className="sticky top-0 z-50 border-b border-border/60 bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link
          href="/"
          className="font-display text-lg font-bold tracking-[0.25em] text-brand-gold"
        >
          ACCSHOPP
        </Link>
        <nav className="hidden items-center gap-7 text-sm text-muted-foreground lg:flex">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="transition-colors hover:text-foreground"
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          {session?.user ? (
            <>
              {session.user.role === "admin" && (
                <Button asChild variant="ghost" size="sm">
                  <Link href="/admin">Admin</Link>
                </Button>
              )}
              <Button asChild variant="outline" size="sm">
                <Link href="/dashboard">Dashboard</Link>
              </Button>
            </>
          ) : (
            <Button asChild variant="ghost" size="sm" className="hidden lg:inline-flex">
              <Link href="/affiliates/login">Affiliate login</Link>
            </Button>
          )}
          <Button asChild size="sm">
            <Link href="/accounts">Buy now</Link>
          </Button>
          <MobileMenu links={session?.user ? links : [...links, { href: "/affiliates/login", label: "Affiliate login" }]} />
        </div>
      </div>
    </header>
  );
}
