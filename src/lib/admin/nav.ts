/**
 * Every link in the admin's menus, in one place so a test can check each
 * one opens a real page. Plain data, safe to import from client components.
 */

export type NavItem = { href: string; label: string; hint?: string; /** Other paths that light this item up. */ also?: string[] };

/** The six everyday areas, in this order. */
export const PRIMARY_NAV: NavItem[] = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/orders", label: "Orders", also: ["/admin/claims", "/admin/allocations"] },
  { href: "/admin/partners", label: "Partners", also: ["/admin/payment-links"] },
  { href: "/admin/inventory", label: "Inventory", also: ["/admin/purchasing", "/admin/suppliers"] },
  { href: "/admin/finances", label: "Finances", also: ["/admin/records"] },
  { href: "/admin/support", label: "Support" },
];

/** The single Ask entry: search by code, email or name, or ask in plain words. */
export const ASK_NAV: NavItem = { href: "/admin/ask", label: "Ask" };

/** Lower-frequency pages, under More. */
export const MORE_NAV: NavItem[] = [
  { href: "/admin/customers", label: "Customers", hint: "Everyone who paid, by lifetime value" },
  { href: "/admin/affiliates", label: "Affiliates", hint: "Referral links, commissions and payouts" },
  { href: "/admin/applications", label: "Applications", hint: "People asking to become partners" },
  { href: "/admin/inquiries", label: "Inquiries", hint: "Bulk order requests from the site" },
  { href: "/admin/sources", label: "Sale sources", hint: "Tracked links, and where sales come from" },
  { href: "/admin/promo-codes", label: "Promo codes", hint: "Make codes and turn them on or off" },
  { href: "/admin/testimonials", label: "Testimonials", hint: "Reviews shown on the site" },
  { href: "/admin/products", label: "Products", hint: "What you sell and the prices" },
  { href: "/admin/records", label: "Manual records", hint: "Sales and replacements entered by hand" },
  { href: "/admin/daily-operations", label: "Daily Ops archive", hint: "Past tasks, notes and fulfilment lists" },
  { href: "/admin/payments", label: "Payment settings", hint: "Blitz card checkout and key" },
  { href: "/admin/connector", label: "ChatGPT connection", hint: "Your own assistant for purchasing, on or off" },
  { href: "/admin/support/settings", label: "Support bot settings", hint: "Servers, channels and team roles" },
];

/** The New menu. Manual records sit below a divider, on purpose. */
export const NEW_ACTIONS: NavItem[] = [
  { href: "/admin/payment-links/new", label: "Payment link", hint: "For a partner, at an agreed price" },
  { href: "/admin/purchasing?new=purchase-order#new-purchase-order", label: "Purchase order", hint: "Order accounts from a supplier" },
  { href: "/admin/purchasing?new=payment#record-supplier-payment", label: "Supplier payment", hint: "Record money paid, an advance, refund or credit" },
  { href: "/admin/partners?new=partner", label: "Partner", hint: "A coach who buys at partner prices" },
];

export const NEW_MANUAL_ACTIONS: NavItem[] = [
  { href: "/admin/records?new=manual#manual-sale", label: "Manual sale", hint: "Paid outside the CRM" },
  { href: "/admin/records?new=bulk#bulk-by-hand", label: "Bulk order by hand", hint: "Paid outside a payment link" },
  { href: "/admin/records?new=replacement#replacement", label: "Replacement", hint: "An account replaced for a buyer" },
];

/** Tabs across the Inventory area. */
export const INVENTORY_TABS: NavItem[] = [
  { href: "/admin/inventory", label: "Stock" },
  { href: "/admin/purchasing", label: "Purchasing" },
  { href: "/admin/suppliers", label: "Suppliers" },
  { href: "/admin/purchasing/finance", label: "Supplier finance" },
];

/** Tabs across the Orders area. */
export const ORDERS_TABS: NavItem[] = [
  { href: "/admin/orders", label: "All orders" },
  { href: "/admin/orders?view=queue", label: "Site order queue" },
  { href: "/admin/fulfillment", label: "Waiting for" },
  { href: "/admin/claims", label: "Claims" },
  { href: "/admin/orders/failed", label: "Failed checkouts" },
];

export function navPath(href: string): string {
  return href.split(/[?#]/)[0];
}

export function isActive(pathname: string, item: NavItem): boolean {
  const match = (h: string) => (h === "/admin" ? pathname === "/admin" : pathname === h || pathname.startsWith(h + "/"));
  return match(navPath(item.href)) || (item.also ?? []).some(match);
}
