"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Lock, Menu, Plus, Search, Sparkles, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ASK_NAV, MORE_NAV, NEW_ACTIONS, NEW_MANUAL_ACTIONS, PRIMARY_NAV, isActive, type NavItem } from "@/lib/admin/nav";
import { cn } from "@/lib/utils";
import { CrmThemeToggle } from "./crm-theme";

export function AppNav({
  extra,
  signOutAction,
}: {
  /** Extra controls on the right (push alerts toggle). */
  extra?: React.ReactNode;
  signOutAction: () => Promise<void>;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Close the phone menu on navigation.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setOpen(false), [pathname]);
  const moreActive = MORE_NAV.some((i) => isActive(pathname, i));

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/75 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[84rem] items-center gap-3 px-4 sm:px-5 2xl:max-w-[112rem]">
        <a href="/admin" className="flex shrink-0 items-center gap-2.5 whitespace-nowrap" aria-label="Overview">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/admin/icon-192.png" alt="" width={36} height={36} className="size-9 rounded-lg ring-1 ring-foreground/10" />
          <span className="hidden font-display text-lg font-semibold tracking-tight min-[1600px]:inline">ACCSHOPP CRM</span>
        </a>

        <nav className="hidden items-center gap-0.5 whitespace-nowrap lg:flex" aria-label="Main">
          {PRIMARY_NAV.map((item) => (
            <NavLink key={item.href} item={item} active={isActive(pathname, item)} />
          ))}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "flex items-center gap-1 rounded-lg px-3 py-2 text-[15px] font-medium outline-none transition-colors",
                moreActive ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              More
              <ChevronDown className="size-3.5 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-72" align="start">
              {MORE_NAV.map((item) => (
                <MenuLink key={item.href} item={item} active={isActive(pathname, item)} />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>

        <div className="ml-auto flex items-center gap-1.5 whitespace-nowrap sm:gap-2">
          <Link
            href={ASK_NAV.href}
            aria-current={isActive(pathname, ASK_NAV) ? "page" : undefined}
            aria-label="Ask: search or ask a question"
            className={cn(
              "flex items-center gap-2 rounded-full border border-border/70 px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground",
              isActive(pathname, ASK_NAV) && "border-primary/60 text-foreground",
            )}
          >
            <Search className="size-4" />
            <span className="hidden sm:inline">Ask</span>
          </Link>
          <NewMenu />
          <span className="mx-1 hidden h-5 w-px bg-border/70 sm:block" aria-hidden />
          <button
            type="button"
            aria-label="What's new"
            title="What's new"
            onClick={() => window.dispatchEvent(new Event("open-whatsnew"))}
            className="hidden size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:grid"
          >
            <Sparkles className="size-4" />
          </button>
          <span className="hidden sm:contents">{extra}</span>
          <span className="hidden sm:contents">
            <CrmThemeToggle />
          </span>
          <form action={signOutAction} className="hidden sm:block">
            <button type="submit" aria-label="Sign out" title="Sign out" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
              <Lock className="size-4" />
            </button>
          </form>
          <button
            type="button"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>

      {/* phone and narrow screens */}
      {open && (
        <nav className="max-h-[80vh] overflow-y-auto border-t border-border/70 bg-background/95 px-3 pb-4 pt-2 backdrop-blur-xl lg:hidden" aria-label="Menu">
          <div className="grid grid-cols-2 gap-1.5">
            {PRIMARY_NAV.map((item) => {
              const active = isActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded-lg border px-3 py-3 text-[15px] font-medium transition-colors",
                    active ? "border-primary/50 bg-primary/15 text-foreground" : "border-border/60 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
          <p className="mt-4 px-1 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">More</p>
          <div className="mt-1">
            {MORE_NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive(pathname, item) ? "page" : undefined}
                className={cn(
                  "flex items-center rounded-md px-3 py-2 text-sm transition-colors",
                  isActive(pathname, item) ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {item.label}
              </Link>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 border-t border-border/60 px-1 pt-3">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event("open-whatsnew"))}
              className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              <Sparkles className="size-4" /> What&apos;s new
            </button>
            <span className="ml-auto flex items-center gap-1.5 sm:hidden">
              {extra}
              <CrmThemeToggle />
              <form action={signOutAction}>
                <button type="submit" aria-label="Sign out" title="Sign out" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
                  <Lock className="size-4" />
                </button>
              </form>
            </span>
          </div>
        </nav>
      )}
    </header>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative rounded-lg px-3 py-2 text-[15px] font-medium transition-colors",
        active ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {item.label}
    </Link>
  );
}

function MenuLink({ item, active }: { item: NavItem; active?: boolean }) {
  return (
    <DropdownMenuItem asChild className={cn("flex flex-col items-start gap-0.5 py-2", active && "bg-muted text-foreground")}>
      <Link href={item.href}>
        <span className="text-sm font-medium">{item.label}</span>
        {item.hint && <span className="text-xs leading-snug text-muted-foreground">{item.hint}</span>}
      </Link>
    </DropdownMenuItem>
  );
}

/** One New button on every page. Hand-entered records sit below a divider, on purpose. */
function NewMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex items-center gap-1.5 rounded-full bg-gradient-to-r from-primary to-primary/75 px-3.5 py-1.5 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/25 outline-none transition-all hover:-translate-y-px hover:shadow-lg hover:shadow-primary/35 focus-visible:ring-2 focus-visible:ring-primary/50 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
        <Plus className="size-4" />
        New
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-72" align="end">
        {NEW_ACTIONS.map((item) => (
          <MenuLink key={item.href} item={item} />
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="font-mono text-[10px] font-normal uppercase tracking-[0.15em] text-muted-foreground">Manual records</DropdownMenuLabel>
        {NEW_MANUAL_ACTIONS.map((item) => (
          <MenuLink key={item.href} item={item} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
