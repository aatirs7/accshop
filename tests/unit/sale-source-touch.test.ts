import { describe, expect, test } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { SRC_COOKIE, SRC_MAX_AGE, affiliateLanding, cleanTag, readTouches, resolveSource, writeTouches } from "@/lib/sources/touch";
import { newTag } from "@/lib/sources/store";
import { TAG_CHANNELS, type Channel, type Platform } from "@/lib/sources/constants";

const NOW = new Date();
const secs = Math.floor(NOW.getTime() / 1000);
const TYPED = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "none" };
const FROM_LINK = { ...TYPED, "sec-fetch-site": "cross-site", referer: "https://www.example.test/" };

function open(path: string, headers: Record<string, string> = TYPED, cookie?: string, method = "GET") {
  const res = proxy(new NextRequest(`http://localhost${path}`, { method, headers: { ...headers, ...(cookie ? { cookie } : {}) } }));
  const src = res.cookies.get(SRC_COOKIE)?.value;
  return { location: res.headers.get("location"), src, touches: readTouches(src), aff: res.cookies.get("acc_aff")?.value };
}

describe("tags", () => {
  test("our own tags pass; anything odd is refused", () => {
    for (const c of TAG_CHANNELS) for (let i = 0; i < 20; i++) expect(cleanTag(newTag(c))).toMatch(/^[a-z]+-[a-z0-9]{6}$/);
    for (const bad of [undefined, "", "a", "x".repeat(33), "bad tag", "<script>", "live--x", "-live", "a@b.c", "live.x", "live~x", "a-b-c-d-e"]) expect(cleanTag(bad)).toBeNull();
  });
});

describe("landing", () => {
  test("a tracked link is stored on a redirect to the same page without it", () => {
    const r = open("/accounts?src=live-abc234&x=1", FROM_LINK);
    expect(new URL(r.location!).search).toBe("?x=1");
    expect(r.touches).toMatchObject({ first: { kind: "tag", tag: "live-abc234" }, last: { kind: "tag", tag: "live-abc234" } });
    expect(r.aff).toBeUndefined();
  });

  test("with ?code= too, both are stored in one redirect; checkout keeps its code", () => {
    const r = open("/accounts?code=shop&src=live-abc234", FROM_LINK);
    expect(new URL(r.location!).search).toBe("");
    expect(r.aff).toBe("SHOP");
    expect(r.touches!.last).toMatchObject({ kind: "tag" });
    const c = open("/checkout/p?code=shop&src=live-abc234", FROM_LINK);
    expect(new URL(c.location!).search).toBe("?code=shop");
    expect(c.aff).toBe("SHOP");
  });

  test("affiliate handling without ?src= is exactly as before", () => {
    const r = open("/accounts?code=shop");
    expect([new URL(r.location!).search, r.aff]).toEqual(["", "SHOP"]);
    expect(r.touches!.last.kind).toBe("ref");
    const c = open("/checkout/p?code=shop");
    expect([c.location, c.aff]).toEqual([null, "SHOP"]);
    expect(open("/accounts").aff).toBeUndefined();
  });

  test("website only when the browser says nothing led here", () => {
    expect(open("/").touches!.last.kind).toBe("direct");
    expect(open("/", FROM_LINK).touches!.last.kind).toBe("unknown");
    expect(open("/", { ...TYPED, "sec-fetch-site": "cross-site" }).touches!.last.kind).toBe("unknown");
    expect(open("/", { ...TYPED, "sec-fetch-site": "same-origin" }).touches!.last.kind).toBe("unknown");
    expect(open("/", {}).touches!.last.kind).toBe("unknown");
    for (const q of ["ref=abc", "code=!", "utm_source=x", "fbclid=1", "ttclid=1"]) expect([q, open(`/accounts/p?${q}`).touches!.last.kind]).toEqual([q, "unknown"]);
  });

  test("a malformed tag is dropped from the address and never a source or a direct visit", () => {
    const r = open("/accounts?src=%3Cscript%3E");
    expect(new URL(r.location!).search).toBe("");
    expect(r.touches!.last.kind).toBe("unknown");
    const had = writeTouches({ first: { kind: "tag", tag: "live-abc234", at: secs }, last: { kind: "tag", tag: "live-abc234", at: secs } });
    expect(open("/accounts?src=%3Cscript%3E", TYPED, `${SRC_COOKIE}=${had}`).src).toBeUndefined();
  });

  test("the first touch stays, the last tracked link wins, and a plain visit never replaces one", () => {
    const one = open("/").src!;
    const two = open("/?src=live-abc234", FROM_LINK, `${SRC_COOKIE}=${one}`);
    expect(two.touches).toMatchObject({ first: { kind: "direct" }, last: { kind: "tag", tag: "live-abc234" } });
    expect(open("/", TYPED, `${SRC_COOKIE}=${two.src}`).src).toBeUndefined();
    const three = open("/?src=post-abc234", FROM_LINK, `${SRC_COOKIE}=${two.src}`);
    expect(three.touches).toMatchObject({ first: { kind: "direct" }, last: { tag: "post-abc234" } });
  });

  test("Next's own requests, form posts and private pages are not visits", () => {
    expect(open("/?src=live-abc234", { "sec-fetch-dest": "empty" })).toMatchObject({ location: null, src: undefined });
    expect(open("/", { ...TYPED, "sec-purpose": "prefetch;prerender" }).src).toBeUndefined();
    expect(open("/", TYPED, undefined, "POST").src).toBeUndefined();
    for (const p of ["/admin", "/pay/w/abc", "/partner-portal", "/supplier/abc", "/affiliates/login", "/r/SHOP"]) expect([p, open(p).src]).toEqual([p, undefined]);
    expect(open("/affiliates").src).toBeDefined();
  });

  test("/r/CODE is a referral visit when valid, and never a direct one", () => {
    expect(readTouches(affiliateLanding(undefined, true))!.last.kind).toBe("ref");
    expect(readTouches(affiliateLanding(undefined, false))!.last.kind).toBe("unknown");
    const had = open("/?src=live-abc234").src!;
    expect(affiliateLanding(had, false)).toBeNull();
    expect(readTouches(affiliateLanding(had, true))).toMatchObject({ first: { kind: "tag" }, last: { kind: "ref" } });
  });
});

describe("cookie", () => {
  test("holds two kinds, tags and times and nothing else", () => {
    expect(open("/?src=live-abc234").src).toMatch(/^t\.live-abc234\.\d{10}~t\.live-abc234\.\d{10}$/);
    expect(open("/accounts?code=SHOP").src).not.toMatch(/shop/i);
  });
  test("missing, edited, future or expired values are ignored without an error", () => {
    const t = (at: number) => `d..${at}~d..${at}`;
    for (const bad of [undefined, "", "~", "AFFY", "t..1~t..1", `x..${secs}~x..${secs}`, `d.tag.${secs}~d.tag.${secs}`, `t.BAD!.${secs}~t.BAD!.${secs}`, t(secs + 9999), t(secs - SRC_MAX_AGE - 5), "x".repeat(5000)]) {
      expect(readTouches(bad, NOW)).toBeNull();
    }
    expect(readTouches(`d..${secs - SRC_MAX_AGE - 5}~u..${secs}`, NOW)).toMatchObject({ first: { kind: "unknown" }, last: { kind: "unknown" } });
  });
});

describe("what is saved at checkout", () => {
  const tags = new Map<string, { channel: Channel; platform: Platform | null }>([["live-abc234", { channel: "live", platform: "tiktok" }]]);
  const tag = (t: string, ago = 0) => ({ kind: "tag" as const, tag: t, at: secs - ago });
  const at = (kind: "ref" | "direct" | "unknown", ago = 0) => ({ kind, at: secs - ago });
  const run = (o: Partial<Parameters<typeof resolveSource>[0]>) => {
    const r = resolveSource({ touches: null, tags, referred: false, codeTyped: false, partnerPrice: false, now: NOW, ...o });
    return [r.first?.channel ?? null, r.last.channel, r.last.knownBy];
  };
  test.each([
    ["no cookie", {}, [null, "unknown", "unknown"]],
    ["a LIVE link", { touches: { first: at("direct", 9), last: tag("live-abc234") } }, ["website", "live", "tracked_link"]],
    ["a tag not on the list falls back to the other touch", { touches: { first: tag("live-abc234", 9), last: tag("live-zzz999") } }, ["live", "live", "tracked_link"]],
    ["only a tag not on the list", { touches: { first: tag("go-zzz999"), last: tag("go-zzz999") } }, [null, "unknown", "unknown"]],
    ["an affiliate link that was credited", { touches: { first: tag("live-abc234", 9), last: at("ref") }, referred: true }, ["live", "referral", "tracked_link"]],
    ["an affiliate link that was not credited", { touches: { first: at("ref"), last: at("ref") } }, [null, "unknown", "unknown"]],
    ["a referral code typed at checkout", { touches: { first: tag("live-abc234"), last: tag("live-abc234") }, referred: true, codeTyped: true }, ["live", "referral", "buyer_said"]],
    ["credited by an older link, then a LIVE link", { touches: { first: tag("live-abc234"), last: tag("live-abc234") }, referred: true }, ["live", "live", "tracked_link"]],
    ["credited by a link from before this", { referred: true }, [null, "referral", "tracked_link"]],
    ["a partner price with no link", { partnerPrice: true }, [null, "wholesale", "shop_record"]],
    ["a partner price through a LIVE link", { touches: { first: tag("live-abc234"), last: tag("live-abc234") }, partnerPrice: true }, ["live", "live", "tracked_link"]],
  ])("%s", (_n, input, want) => {
    expect(run(input)).toEqual(want);
  });
});
