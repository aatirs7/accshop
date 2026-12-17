"use server";

import { z } from "zod";
import { activePromoCodes } from "@/lib/promo-status";

/**
 * What one typed promo code takes off, in cents, or null when it isn't a live
 * code. For the checkout price preview: the page never receives the list of
 * codes, and startCheckout still decides the real discount.
 */
export async function checkPromo(input: string): Promise<number | null> {
  const code = z.string().trim().min(1).max(20).safeParse(input);
  if (!code.success) return null;
  return (await activePromoCodes())[code.data.toUpperCase()] ?? null;
}
