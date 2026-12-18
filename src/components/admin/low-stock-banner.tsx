import Link from "next/link";
import type { LowStockAlert } from "@/lib/finance/reports";

/** Internal low-stock alert. Shown in the admin only; nothing is sent anywhere. */
export function LowStockBanner({ alerts }: { alerts: LowStockAlert[] }) {
  if (alerts.length === 0) return null;
  return (
    <Link
      href="/admin/purchasing/finance"
      className="block rounded-lg border border-brand-warning/60 px-4 py-3 text-center text-sm text-brand-warning hover:border-brand-warning"
    >
      {alerts.map((a) => `Low stock: ${a.ready} ${a.name} ready (alert below ${a.minReady}).`).join(" ")} Open Purchasing to reorder.
    </Link>
  );
}
