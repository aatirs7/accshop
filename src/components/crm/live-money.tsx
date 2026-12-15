"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { formatMoney } from "@/lib/format";

const OPEN_MS = 1800;
const LIVE_MS = 1400;
/** How long the green glow lingers after the number lands. */
const GLOW_TAIL_MS = 900;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * A money stat that counts up when it grows.
 *
 * On open it always counts up. When money came in over the last 24 hours it
 * counts from (total minus that gain) up to the total with a green glow, so
 * the owner sees how much the number grew. With no gain it counts up from
 * zero without the glow. While the page stays open, any later increase (a
 * refresh after a sale) counts up from the number on screen with the glow.
 * Decreases and reduced-motion users just get the new number. Screen readers
 * always read the real total.
 */
export function LiveMoney({ cents, todayCents = 0 }: { cents: number; todayCents?: number }) {
  const gained = todayCents > 0;
  const start = gained ? Math.max(0, cents - todayCents) : Math.min(0, cents);
  // What the server paints before hydration, so the count-up starts clean
  // instead of flashing the total first. Kept fixed so React never rewrites
  // the text the animation owns.
  const [initialText] = useState(() => formatMoney(start));
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef<number | null>(null);
  const glowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opening = shown.current === null;
    const from = opening ? start : (shown.current as number);
    const tile = el.closest<HTMLElement>(".crm-metric");

    if (cents <= from) {
      shown.current = cents;
      el.textContent = formatMoney(cents);
      return;
    }

    const duration = opening ? OPEN_MS : LIVE_MS;
    // Green glow only for a real increase, not the plain reveal on open.
    const glow = !opening || gained;
    if (tile && glow) {
      clearTimeout(glowTimer.current);
      tile.dataset.rising = "";
    }
    const endGlow = (after: number) => {
      clearTimeout(glowTimer.current);
      glowTimer.current = setTimeout(() => {
        if (tile) delete tile.dataset.rising;
      }, after);
    };

    if (prefersReducedMotion()) {
      shown.current = cents;
      el.textContent = formatMoney(cents);
      endGlow(GLOW_TAIL_MS + 600);
      return;
    }

    // Step in whole dollars so the figure doesn't flicker through cents.
    let frame = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - t, 4);
      const value = t >= 1 ? cents : Math.round((from + (cents - from) * eased) / 100) * 100;
      shown.current = value;
      el.textContent = formatMoney(value);
      if (t < 1) frame = requestAnimationFrame(tick);
      else endGlow(GLOW_TAIL_MS);
    };
    el.textContent = formatMoney(from);
    shown.current = from;
    frame = requestAnimationFrame(tick);
    endGlow(duration + GLOW_TAIL_MS);
    return () => cancelAnimationFrame(frame);
  }, [cents, start, gained]);

  return (
    <>
      <span className="sr-only">{formatMoney(cents)}</span>
      <span ref={ref} aria-hidden="true" className="tabular-nums">
        {initialText}
      </span>
    </>
  );
}
