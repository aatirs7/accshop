"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { INVENTORY_TABS, ORDERS_TABS, navPath, type NavItem } from "@/lib/admin/nav";
import { cn } from "@/lib/utils";

/** Tabs across one area of the admin (Inventory, Orders). The current page is highlighted. */
function SectionTabs({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const view = search.get("view");
  const current = (item: NavItem) => {
    const [path, query] = item.href.split("?");
    const wantView = new URLSearchParams(query ?? "").get("view");
    if (pathname !== navPath(path) && !pathname.startsWith(navPath(path) + "/")) return false;
    // A more specific tab (a deeper path) wins over its parent.
    if (items.some((o) => o !== item && navPath(o.href).startsWith(navPath(path) + "/") && (pathname === navPath(o.href) || pathname.startsWith(navPath(o.href) + "/")))) return false;
    return pathname === navPath(path) ? (wantView ?? null) === (view ?? null) : wantView == null;
  };
  return (
    <nav aria-label={label} className="-mx-1 flex overflow-x-auto px-1 [scrollbar-width:none]">
      <div className="mx-auto flex w-max gap-1 rounded-full border border-border/60 bg-card/60 p-1">
        {items.map((item) => {
          const on = current(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={on ? "page" : undefined}
              className={cn(
                "whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm transition-colors",
                on ? "bg-primary/20 font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function InventoryTabs() {
  return <SectionTabs items={INVENTORY_TABS} label="Inventory" />;
}

export function OrdersTabs() {
  return <SectionTabs items={ORDERS_TABS} label="Orders" />;
}
