/**
 * Names and ticket titles come from Discord, so anyone can put anything in
 * them. They are labels only: no control or direction characters, no line
 * breaks, one sensible length. React escapes the rest where they are shown.
 */
export function cleanLabel(raw: unknown, max = 80): string {
  const t = String(raw ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...t].slice(0, max).join("") || "No name";
}

/** The end of a Discord id, enough to tell two people with the same name apart. */
export const idEnd = (id: string) => id.slice(-4);

export const isDiscordId = (v: unknown): v is string => typeof v === "string" && /^\d{5,25}$/.test(v);
