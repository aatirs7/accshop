"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/**
 * The admin CRM's own light/dark theme. The storefront's <html> is always
 * dark, so the admin theme lives on <body> (classes "crm crm-light" or
 * "crm crm-dark") where dropdowns, dialogs and toasts also inherit it.
 * The choice is remembered on this device.
 */
import { CRM_THEME_KEY as KEY } from "./crm-theme-script";

/** Keeps the body classes in place while the admin is open, and removes them when leaving it. */
export function CrmBody({ fontClasses }: { fontClasses: string }) {
  useEffect(() => {
    const b = document.body;
    const fonts = fontClasses.split(" ").filter(Boolean);
    const theme = localStorage.getItem(KEY) === "light" ? "light" : "dark";
    b.classList.add("crm", `crm-${theme}`, ...fonts);
    return () => b.classList.remove("crm", "crm-light", "crm-dark", ...fonts);
  }, [fontClasses]);
  return null;
}

export function CrmThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(document.body.classList.contains("crm-light") ? "light" : "dark");
  }, []);
  const flip = () => {
    const next = theme === "light" ? "dark" : "light";
    document.body.classList.remove("crm-light", "crm-dark");
    document.body.classList.add(`crm-${next}`);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode */
    }
    setTheme(next);
  };
  return (
    <button
      type="button"
      onClick={flip}
      aria-label="Toggle theme"
      title="Toggle theme"
      className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {theme === null ? <span className="size-4" /> : theme === "light" ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </button>
  );
}
