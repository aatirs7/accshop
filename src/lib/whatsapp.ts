/** The chat link for a full number with its country code, or null. A wrong number is worse than no link. */
export function whatsappLink(number: string): string | null {
  const n = number.trim();
  if (!/^\+[\d\s().-]+$/.test(n)) return null;
  const digits = n.replace(/\D/g, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
}
