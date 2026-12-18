"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Lock, Menu, Sparkles, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { CrmThemeToggle } from "./crm-theme";

type Item = { href: string; label: string; hint?: string };

/** Everyday pages, left of Ask. */
const MAIN: Item[] = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/operations", label: "Operations" },
  { href: "/admin/daily-operations", label: "Daily Ops" },
  { href: "/admin/orders", label: "Orders" },
  { href: "/admin/customers", label: "Customers" },
  { href: "/admin/support", label: "Support" },
];

/** Menus, right of Ask. */
const MENUS: { label: string; items: Item[] }[] = [
  {
    label: "Partners",
    items: [
      { href: "/admin/partners", label: "Partners", hint: "Coaches who buy at partner prices" },
      { href: "/admin/affiliates", label: "Affiliates", hint: "Referral links, commissions and payouts" },
      { href: "/admin/applications", label: "Applications", hint: "People asking to become partners" },
    ],
  },
  {
    label: "More",
    items: [
      { href: "/admin/payments", label: "Payments", hint: "Blitz card checkout" },
      { href: "/admin/promo-codes", label: "Promo codes", hint: "Turn codes on or off" },
      { href: "/admin/products", label: "Products", hint: "What you sell and the prices" },
      { href: "/admin/inventory", label: "Inventory", hint: "Accounts in stock" },
      { href: "/admin/suppliers", label: "Suppliers", hint: "Who you buy accounts from" },
      { href: "/admin/purchasing", label: "Purchasing", hint: "Purchase orders and supplier payments" },
      { href: "/admin/claims", label: "Claims", hint: "Warranty claims and replacements" },
      { href: "/admin/inquiries", label: "Inquiries", hint: "Bulk order requests" },
      { href: "/admin/testimonials", label: "Testimonials", hint: "Reviews shown on the site" },
    ],
  },
];

function isActive(pathname: string, href: string) {
  return href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(href + "/");
}

export function AppNav({
  pages,
  extra,
  signOutAction,
}: {
  /** Pages that exist in this build (Ask / Operations appear once they do). */
  pages: { ask: boolean; operations: boolean };
  /** Extra controls on the right (push alerts toggle). */
  extra?: React.ReactNode;
  signOutAction: () => Promise<void>;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Close the phone menu on navigation.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setOpen(false), [pathname]);

  const main = MAIN.filter((m) => m.href !== "/admin/operations" || pages.operations);
  const all: Item[] = [...main, ...(pages.ask ? [{ href: "/admin/ask", label: "Ask" }] : []), ...MENUS.flatMap((m) => m.items)];

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/70 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
      <div className="mx-auto grid h-16 max-w-[84rem] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-5 2xl:max-w-[112rem]">
        {/* left: wordmark, then the everyday pages ending next to Ask */}
        <div className="flex min-w-0 items-center gap-4">
          <a href="/admin" className="flex items-center gap-2.5 justify-self-start whitespace-nowrap">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/admin/icon-192.png" alt="" width={36} height={36} className="size-9 rounded-lg ring-1 ring-foreground/10" />
            <span className="hidden font-display text-lg font-semibold tracking-tight sm:inline xl:hidden min-[1760px]:inline">ACCSHOPP CRM</span>
          </a>
          <nav className="ml-auto hidden items-center gap-0.5 whitespace-nowrap xl:flex" aria-label="Main">
            {main.map((item) => (
              <NavLink key={item.href} item={item} active={isActive(pathname, item.href)} />
            ))}
          </nav>
        </div>

        {/* centre: Ask, at the exact middle of the page */}
        <div className="hidden px-3 xl:block">{pages.ask && <AskButton active={isActive(pathname, "/admin/ask")} />}</div>

        {/* right: menus, then the controls */}
        <div className="col-start-3 flex min-w-0 items-center gap-2 2xl:gap-4">
          <nav className="hidden items-center gap-0.5 whitespace-nowrap xl:flex" aria-label="More">
            {MENUS.map((m) => {
              const current = m.items.some((i) => isActive(pathname, i.href));
              return (
                <DropdownMenu key={m.label}>
                  <DropdownMenuTrigger
                    className={cn(
                      "flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-[14px] font-medium outline-none transition-colors xl:px-3 xl:text-[15px]",
                      current ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m.label}
                    <ChevronDown className="size-3.5 opacity-70" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-72">
                    {m.items.map((item) => (
                      <DropdownMenuItem key={item.href} asChild className={cn("flex flex-col items-start gap-0.5 py-2", isActive(pathname, item.href) && "bg-muted text-foreground")}>
                        <Link href={item.href}>
                          <span className="text-sm font-medium">{item.label}</span>
                          {item.hint && <span className="text-xs leading-snug text-muted-foreground">{item.hint}</span>}
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1.5 whitespace-nowrap 2xl:gap-3">
            <button
              type="button"
              aria-label="What's new"
              title="What's new"
              onClick={() => window.dispatchEvent(new Event("open-whatsnew"))}
              className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Sparkles className="size-4" />
            </button>
            {extra}
            <CrmThemeToggle />
            <form action={signOutAction}>
              <button type="submit" aria-label="Sign out" title="Sign out" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
                <Lock className="size-4" />
              </button>
            </form>
            <div className="xl:hidden">
              <button
                type="button"
                aria-label={open ? "Close menu" : "Open menu"}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
                className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {open ? <X className="size-5" /> : <Menu className="size-5" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* phone menu */}
      {open && (
        <nav className="max-h-[75vh] overflow-y-auto border-t border-border/70 bg-background/95 px-3 py-2 backdrop-blur-xl xl:hidden">
          {all.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center rounded-md px-3 py-2.5 font-mono text-[13px] uppercase tracking-[0.12em] transition-colors",
                  active ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {active && <span className="mr-2 text-primary">▸</span>}
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </header>
  );
}

function NavLink({ item, active }: { item: Item; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-lg px-2.5 py-2 text-[14px] font-medium transition-colors xl:px-3 xl:text-[15px]",
        active ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {item.label}
    </Link>
  );
}

/** Ask the CRM: the one special button in the menu. */
function AskButton({ active }: { active: boolean }) {
  return (
    <Link
      href="/admin/ask"
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex min-w-[9.5rem] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-gradient-to-r from-primary to-primary/75 px-7 py-2 text-[15px] font-semibold text-primary-foreground shadow-md shadow-primary/25 transition-all hover:-translate-y-px hover:shadow-lg hover:shadow-primary/35",
        active && "ring-2 ring-primary/40 ring-offset-2 ring-offset-background",
      )}
    >
      <span className="pointer-events-none absolute inset-0 animate-pulse rounded-xl bg-primary/30 blur-md" aria-hidden />
      <Sparkles className="relative size-4 transition-transform group-hover:rotate-12" />
      <span className="relative">Ask</span>
    </Link>
  );
}
