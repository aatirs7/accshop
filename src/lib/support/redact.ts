/**
 * Strip secrets from ticket text before it is stored or used for training:
 * passwords, verification codes, emails, phone numbers and card-like numbers.
 * Deliberately aggressive; a redacted word costs nothing, a stored password does.
 */
const RULES: [RegExp, string][] = [
  // "password: xyz", "pw - xyz", "pass is xyz", "login: xyz"
  [/\b(pass(?:word)?|pwd?|passcode|pin|login|log-in|credentials?)\b(\s*(?:is|:|=|-|->)\s*)(\S+)/gi, "$1$2[password removed]"],
  // emails (often the account login)
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email removed]"],
  // card-like and long digit runs (cards, phone numbers)
  [/\b(?:\d[ -]?){9,19}\b/g, "[number removed]"],
  [/\+?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/g, "[number removed]"],
];

// Verification / 2FA codes: standalone 4-8 digit numbers. Years (2020-2039),
// money ($1500) and counts ("5000 followers") are left alone.
const CODE = /(\$\s?)?\b(\d{4,8})\b(\s*(?:followers|views|likes|gmv|usd|dollars|k\b))?/gi;

export function redact(text: string): string {
  let out = text ?? "";
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out.replace(CODE, (m, money: string | undefined, digits: string, unit: string | undefined) => {
    if (money || unit) return m;
    if (digits.length === 4 && /^20[23]\d$/.test(digits)) return m;
    return "[code removed]";
  });
}

/** True when text looks like it carries a login or code, so it must never be auto-sent or learned from verbatim. */
export function looksSensitive(text: string): boolean {
  return redact(text) !== text;
}

/**
 * Warranty terms are private between staff and the buyers (Millie and Evan) and
 * must never reach the bot. Blocks text that pairs "warranty" with actual terms
 * (a period, coverage or a replacement promise). A rule that only says
 * "never discuss warranty" is allowed.
 */
export function mentionsWarrantyTerms(text: string): boolean {
  if (!/warrant/i.test(text)) return false;
  return /\b\d+\s*(-|to)?\s*\d*\s*(hour|hr|day|week|month|year)s?\b|\bcovered\b|\bcoverage (is|lasts|of)\b|\bfree replacement\b|\breplace(d|ment)? (within|for free|at no)/i.test(text);
}
