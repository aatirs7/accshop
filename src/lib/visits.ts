/**
 * Counting shop visits. Pure, because the browser uses it too.
 *
 * A visit is one browser tab, counted once per step however often a page is
 * reloaded. Steps after the checkout opens are never taken from the browser:
 * they come from the orders themselves (src/lib/admin/funnel.ts).
 */
export const STEPS = ["shop", "product", "checkout"] as const;
export type Step = (typeof STEPS)[number];
export type Device = "phone" | "computer" | "unknown";

/** Every step this page counts for. Order, payment and account pages count for none. */
export function stepsOf(path: string): Step[] {
  if (/^\/checkout\/(?!success$|pay$|zelle$|blitz$)[\w-]+$/.test(path)) return ["shop", "checkout"];
  if (/^\/accounts\/[\w-]+$/.test(path)) return ["shop", "product"];
  return /^\/(?:accounts|testimonials|warranty|refund-policy|partners|affiliates|bulk|contact|leave-review|terms|privacy)?$/.test(path) ? ["shop"] : [];
}

const BOT = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|pingdom|uptime|facebookexternalhit|whatsapp\/|curl|wget|python|axios|node-fetch|scan/i;
/** No browser name at all is treated as a bot: every real browser sends one. */
export const isBot = (ua: string | null) => !ua || BOT.test(ua);

export const deviceOf = (ua: string | null): Device => (!ua ? "unknown" : /Mobi|Android|iPhone|iPad|iPod/i.test(ua) ? "phone" : "computer");
