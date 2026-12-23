/**
 * Where a sale came from: the allowed values and their labels. Plain data,
 * safe in client components. The same lists are checked by the database.
 */

export const CHANNELS = ["live", "post", "outreach", "website", "referral", "wholesale", "other", "unknown"] as const;
export type Channel = (typeof CHANNELS)[number];

export const PLATFORMS = ["tiktok", "instagram", "youtube", "x", "discord", "imessage", "whatsapp", "website", "other"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** What a tracked link can point to. */
export const TAG_CHANNELS = ["live", "post", "outreach", "referral", "other"] as const;
export type TagChannel = (typeof TAG_CHANNELS)[number];

export const KNOWN_BY = ["tracked_link", "buyer_said", "owner_chose", "shop_record", "unknown"] as const;
export type KnownBy = (typeof KNOWN_BY)[number];

export const CHANNEL_LABEL: Record<Channel, string> = {
  live: "LIVE",
  post: "Post or video",
  outreach: "Direct message",
  website: "Website, direct visit",
  referral: "Referral",
  wholesale: "Wholesale relationship",
  other: "Other",
  unknown: "Unknown",
};

export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  x: "X",
  discord: "Discord",
  imessage: "iMessage",
  whatsapp: "WhatsApp",
  website: "Website",
  other: "Other",
};

export const KNOWN_BY_LABEL: Record<KnownBy, string> = {
  tracked_link: "Tracked link",
  buyer_said: "Buyer said so",
  owner_chose: "Chosen by you",
  shop_record: "Recorded by the shop",
  unknown: "Unknown",
};

const oneOf =
  <T extends string>(list: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === "string" && (list as readonly string[]).includes(v);
export const isChannel = oneOf(CHANNELS);
export const isPlatform = oneOf(PLATFORMS);
export const isTagChannel = oneOf(TAG_CHANNELS);

/**
 * The answers to "How did you hear about us?" at checkout. Each one is a
 * source and platform the reports already have. The database checks the keys,
 * so a new one needs a migration.
 */
export const HEARD_FROM = [
  { key: "tiktok_live", label: "TikTok LIVE", channel: "live", platform: "tiktok" },
  { key: "tiktok_video", label: "TikTok video", channel: "post", platform: "tiktok" },
  { key: "instagram", label: "Instagram", channel: "post", platform: "instagram" },
  { key: "message", label: "A message from ACCSHOPP", channel: "outreach", platform: null },
  { key: "friend", label: "A friend or coach", channel: "referral", platform: null },
  { key: "other", label: "Somewhere else", channel: "other", platform: null },
] as const satisfies readonly { key: string; label: string; channel: Channel; platform: Platform | null }[];
export type HeardFrom = (typeof HEARD_FROM)[number];

/** Null for no answer and for anything that is not on the list. */
export const heardFrom = (v: unknown): HeardFrom | null => HEARD_FROM.find((h) => h.key === v) ?? null;

/** The source fields a form starts from. Null means the sale has no record and stays that way. */
export type SourceDraft = { channel: Channel; platform: Platform | null; tag: string | null; knownBy: KnownBy };
export type TagOption = { tag: string; label: string; channel: TagChannel; platform: Platform | null; active: boolean };
