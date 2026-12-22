/**
 * Partner portal co-branding. An admin picks a display name and one accent
 * from this fixed list; nothing a partner types ever becomes a style value.
 * The accent overrides the shop's own --brand-gold inside the portal only.
 */
export const PORTAL_ACCENTS = {
  gold: { label: "Gold", value: null },
  emerald: { label: "Emerald", value: "oklch(0.76 0.13 160)" },
  sapphire: { label: "Sapphire", value: "oklch(0.72 0.13 250)" },
  rose: { label: "Rose", value: "oklch(0.74 0.13 15)" },
  violet: { label: "Violet", value: "oklch(0.72 0.13 300)" },
  silver: { label: "Silver", value: "oklch(0.82 0.01 260)" },
} as const;

export type PortalAccent = keyof typeof PORTAL_ACCENTS;

export type PortalBrand = { displayName: string; accent: PortalAccent };

export function isPortalAccent(v: unknown): v is PortalAccent {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PORTAL_ACCENTS, v);
}

/** Pure: the stored brand, or safe defaults. Unknown keys and values are dropped. */
export function brandFor(stored: unknown, businessName: string): PortalBrand {
  const s = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const name = typeof s.displayName === "string" ? s.displayName.trim().slice(0, 60) : "";
  return {
    displayName: name || businessName,
    accent: isPortalAccent(s.accent) ? s.accent : "gold",
  };
}

/** Inline CSS variables for the portal wrapper. */
export function brandStyle(brand: PortalBrand): Record<string, string> {
  const v = PORTAL_ACCENTS[brand.accent].value;
  return v ? { "--brand-gold": v } : {};
}

/** The shop's own gold, spelled out for the admin, whose theme redefines --brand-gold. Same value as globals.css. */
const SHOP_GOLD = "oklch(0.83 0.115 85)";

/** The accent as members see it, for swatches and the preview inside the admin. */
export function accentColour(accent: PortalAccent): string {
  return PORTAL_ACCENTS[accent].value ?? SHOP_GOLD;
}
