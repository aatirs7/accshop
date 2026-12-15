"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Fired by the sale chime when the paid-order count goes up. */
export const SALE_EVENT = "accshop:sale";

/**
 * Keeps the Overview numbers current while it is open: refreshes the page
 * data when a new sale lands, and when the app comes back to the foreground,
 * so the money stats count up to the new totals.
 */
export function DashboardLive() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => router.refresh();
    const onVis = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener(SALE_EVENT, refresh);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener(SALE_EVENT, refresh);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [router]);
  return null;
}
