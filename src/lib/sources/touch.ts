import type { Channel, HeardFrom, KnownBy, Platform } from "./constants";

/**
 * The first and last way a visitor reached the shop, kept in one first-party
 * cookie until checkout. It holds a kind, a tag we made and a time, twice:
 * no name, email, address, page or affiliate code. It is separate from the
 * affiliate cookie, which this never reads or writes.
 *
 * Pure, with no database, because the proxy runs it on page requests.
 * Whether a tag is on the owner's list is decided at checkout.
 */
export const SRC_COOKIE = "acc_src";
export const SRC_PARAM = "src";
/** 90 days: an older visit says little about today's sale. */
export const SRC_MAX_AGE = 60 * 60 * 24 * 90;

export const srcCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: SRC_MAX_AGE,
  path: "/",
};

/** tag: a tracked link. ref: an affiliate link. direct: a visit seen with no link behind it. unknown: anything else. */
export type Touch = { kind: "tag"; tag: string; at: number } | { kind: "ref" | "direct" | "unknown"; at: number };
export type Touches = { first: Touch; last: Touch };

const TAG_RE = /^[a-z0-9]+(?:-[a-z0-9]+){0,3}$/;

/** A tag in the exact shape we make them, or null. */
export function cleanTag(raw: string | null | undefined): string | null {
  const tag = (raw ?? "").trim().toLowerCase();
  return tag.length >= 3 && tag.length <= 32 && TAG_RE.test(tag) ? tag : null;
}

const CODE = { tag: "t", ref: "r", direct: "d", unknown: "u" } as const;
const KIND = { t: "tag", r: "ref", d: "direct", u: "unknown" } as const;

const write = (t: Touch) => `${CODE[t.kind]}.${t.kind === "tag" ? t.tag : ""}.${t.at}`;

function read(s: string | undefined, now: number): Touch | null {
  const m = /^([trdu])\.([a-z0-9-]*)\.(\d{9,11})$/.exec(s ?? "");
  if (!m) return null;
  const kind = KIND[m[1] as keyof typeof KIND];
  const at = Number(m[3]);
  // A minute of slack for clocks that differ between servers.
  if (at > now + 60 || at < now - SRC_MAX_AGE) return null;
  if (kind !== "tag") return m[2] ? null : { kind, at };
  const tag = cleanTag(m[2]);
  return tag ? { kind, tag, at } : null;
}

export function writeTouches(t: Touches): string {
  return `${write(t.first)}~${write(t.last)}`;
}

/** Null for a missing, edited or expired cookie. Never throws. */
export function readTouches(raw: string | null | undefined, now: Date = new Date()): Touches | null {
  const parts = (raw ?? "").split("~");
  if (parts.length !== 2) return null;
  const secs = Math.floor(now.getTime() / 1000);
  const last = read(parts[1], secs);
  if (!last) return null;
  // The first touch can age out while the last one still counts.
  return { first: read(parts[0], secs) ?? last, last };
}

/** Pages that are not the storefront: a visit there says nothing about where a buyer came from. /r/CODE writes its own. */
const PRIVATE_PATH = /^\/(?:admin|admin-login|dashboard|portal|partner-portal|supplier|pay|claim|login|r)(?:\/|$)|^\/affiliates\/(?:dashboard|live|settings|login|join)(?:\/|$)/;

export type Landing = {
  method: string;
  path: string;
  params: URLSearchParams;
  header: (name: string) => string | null;
  cookie: string | undefined;
  /** A valid affiliate ?code= is on the URL. */
  affiliateCode: boolean;
};

/**
 * What a page request changes. `cookie` is the new value to store, if any;
 * `strip` means the URL carries ?src= and should be reloaded without it.
 *
 * - A tracked link or an affiliate link always becomes the last touch.
 * - A plain visit is only written when nothing is stored yet, so coming back
 *   by typing the address never erases the LIVE the buyer came from.
 * - "direct" needs the browser itself to say no page led here, and nothing
 *   on the URL that points to a link. Everything else is unknown.
 */
export function readLanding(l: Landing, now: Date = new Date()): { cookie?: string; strip: boolean } {
  const none = { strip: false };
  const dest = l.header("sec-fetch-dest");
  if (l.method !== "GET" || PRIVATE_PATH.test(l.path)) return none;
  // Only a page being opened. Next's own data requests and prefetches are not visits.
  if (dest !== null && dest !== "document") return none;
  if (/prefetch/i.test(`${l.header("sec-purpose") ?? ""} ${l.header("purpose") ?? ""}`)) return none;

  const at = Math.floor(now.getTime() / 1000);
  const had = readTouches(l.cookie, now);
  const save = (t: Touch) => writeTouches({ first: had?.first ?? t, last: t });

  const strip = l.params.has(SRC_PARAM);
  const tag = cleanTag(l.params.get(SRC_PARAM));
  if (tag) return { cookie: save({ kind: "tag", tag, at }), strip };
  if (l.affiliateCode) return { cookie: save({ kind: "ref", at }), strip };
  if (had) return { strip };

  // "none" is the browser saying no page led here. A click inside the shop
  // is not that either: where the visitor landed was not seen.
  const typed = l.header("sec-fetch-site") === "none" && dest === "document" && !l.header("referer");
  const marked = [...l.params.keys()].some((k) => k === SRC_PARAM || k === "ref" || k === "code" || /^utm_|clid$/i.test(k));
  return { cookie: save({ kind: typed && !marked ? "direct" : "unknown", at }), strip };
}

/** The cookie after /r/CODE. An unknown or switched off code is not a referral, and not a direct visit either. */
export function affiliateLanding(cookie: string | undefined, valid: boolean, now: Date = new Date()): string | null {
  const had = readTouches(cookie, now);
  if (had && !valid) return null;
  const t: Touch = { kind: valid ? "ref" : "unknown", at: Math.floor(now.getTime() / 1000) };
  return writeTouches({ first: had?.first ?? t, last: t });
}

export type SourcePoint = { channel: Channel; platform: Platform | null; tag: string | null; at: Date | null; knownBy: KnownBy };
/** `heard` is the buyer's own answer at checkout, kept whether or not it became the source. */
export type ResolvedSource = { first: SourcePoint | null; last: SourcePoint; heard?: HeardFrom["key"] };

export const UNKNOWN_SOURCE: ResolvedSource = {
  first: null,
  last: { channel: "unknown", platform: null, tag: null, at: null, knownBy: "unknown" },
};

/**
 * The source saved with a site order. `credit` is what checkout had already
 * decided; it is only read here, and nothing flows back into it.
 */
export function resolveSource(input: {
  touches: Touches | null;
  /** The owner's links that are switched on, by tag. */
  tags: Map<string, { channel: Channel; platform: Platform | null }>;
  /** The order was credited to a referral. */
  referred: boolean;
  /** The credited code was typed at checkout, not carried by a link. */
  codeTyped: boolean;
  /** The order was made at a partner's own price. */
  partnerPrice: boolean;
  /** What the buyer picked under "How did you hear about us?", if anything. */
  heard?: HeardFrom | null;
  now: Date;
}): ResolvedSource {
  const { touches, tags, referred, now } = input;
  const point = (t: Touch | undefined): SourcePoint | null => {
    if (!t) return null;
    const at = new Date(t.at * 1000);
    if (t.kind === "tag") {
      const known = tags.get(t.tag);
      return known ? { ...known, tag: t.tag, at, knownBy: "tracked_link" } : null;
    }
    if (t.kind === "ref") return referred ? { channel: "referral", platform: null, tag: null, at, knownBy: "tracked_link" } : null;
    if (t.kind === "direct") return { channel: "website", platform: "website", tag: null, at, knownBy: "shop_record" };
    return { channel: "unknown", platform: null, tag: null, at, knownBy: "unknown" };
  };
  let first = point(touches?.first);
  // A tag not on the list is ignored, so the other touch still counts.
  let last = point(touches?.last) ?? first;

  const weak = !last || last.channel === "unknown" || last.channel === "website";
  if (referred && last?.channel !== "referral") {
    if (input.codeTyped) last = { channel: "referral", platform: null, tag: null, at: now, knownBy: "buyer_said" };
    // Credited through a link opened before this was recorded: true, but the time isn't known.
    else if (weak) last = { channel: "referral", platform: null, tag: null, at: null, knownBy: "tracked_link" };
  } else if (input.partnerPrice && weak) {
    last = { channel: "wholesale", platform: null, tag: null, at: null, knownBy: "shop_record" };
  }
  // The buyer's answer comes last: only when no link, code or partner price
  // says anything, and never as a first touch, because no moment was seen.
  const heard = input.heard ? { heard: input.heard.key } : {};
  const open = !last || last.channel === "unknown" || last.channel === "website";
  if (input.heard && open && first?.knownBy !== "tracked_link") {
    last = { channel: input.heard.channel, platform: input.heard.platform, tag: null, at: null, knownBy: "buyer_said" };
  }
  if (!last) return UNKNOWN_SOURCE;
  // A first touch is only known when a moment was seen for it.
  if (last.at) first ??= last;
  return { first, last, ...heard };
}
