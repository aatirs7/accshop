/**
 * Whether a partner can be credited for referring a buyer. A name-only
 * partner (no user, created without a contact email) never can, and nobody
 * can refer themselves.
 */
export function partnerCanRefer(partnerUserId: string | null, buyerUserId: string): boolean {
  return partnerUserId != null && partnerUserId !== buyerUserId;
}
