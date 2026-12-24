"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { stepsOf } from "@/lib/visits";

const KEY = "acc_visit";

/** Counts this visit anonymously. The number lives in this tab only and is gone when it closes. */
export function VisitCounter() {
  const path = usePathname();
  useEffect(() => {
    if (!stepsOf(path).length || navigator.webdriver) return;
    try {
      let visit = sessionStorage.getItem(KEY);
      if (!visit) sessionStorage.setItem(KEY, (visit = crypto.randomUUID()));
      void fetch("/api/visit", { method: "POST", body: JSON.stringify({ visit, path }), keepalive: true }).catch(() => {});
    } catch {
      // Storage switched off: this visit is simply not counted.
    }
  }, [path]);
  return null;
}
