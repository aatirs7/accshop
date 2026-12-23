import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Bearer check in constant time. No secret, or a short one, means closed, never open. */
export function feedAccess(header: string | null, secret: string | undefined): "ok" | "closed" | "unauthorized" {
  if (!secret || secret.length < 32) return "closed";
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`)) ? "ok" : "unauthorized";
}
