import { NextResponse, type NextRequest } from "next/server";
import { AFF_COOKIE, affCookieOptions, cleanAffCode } from "@/lib/affiliate-ref";
import { PARTNER_COOKIE, cleanPartnerRef } from "@/lib/partner-ref";
import { SRC_COOKIE, SRC_PARAM, readLanding, srcCookieOptions } from "@/lib/sources/touch";

/**
 * Cheap early redirect for unauthenticated visitors. This only checks cookie
 * presence, the authoritative session/role checks live server-side in
 * requireUser()/requireAdmin(), which every protected page and action calls.
 */
export function proxy(request: NextRequest) {
  // Any page opened with ?code=AFFILIATE tags the visitor to that affiliate,
  // so links shared before /r/CODE existed keep crediting the right person.
  // Checkout re-validates the code, so nothing is trusted from the cookie.
  if (!request.nextUrl.pathname.startsWith("/dashboard")) {
    const code = cleanAffCode(request.nextUrl.searchParams.get("code"));
    // Where the visit came from, for reporting only (src/lib/sources/touch.ts).
    // Its cookie is its own: it never changes the affiliate one or ?ref=.
    const landing = readLanding({
      method: request.method,
      path: request.nextUrl.pathname,
      params: request.nextUrl.searchParams,
      header: (name) => request.headers.get(name),
      cookie: request.cookies.get(SRC_COOKIE)?.value,
      affiliateCode: code !== null,
    });
    // A partner link lives as long as an affiliate one, in a cookie of its own.
    const partnerRef = cleanPartnerRef(request.nextUrl.searchParams.get("ref"));
    const withLanding = (res: NextResponse) => {
      if (partnerRef) res.cookies.set(PARTNER_COOKIE, partnerRef, affCookieOptions);
      if (landing.cookie) res.cookies.set(SRC_COOKIE, landing.cookie, srcCookieOptions);
      return res;
    };
    // Checkout reads ?code= itself, so leave that URL alone.
    const keepCode = !code || request.nextUrl.pathname.startsWith("/checkout");
    // A different code is already saved. Only one that belongs to somebody may
    // replace it, and that needs the database, so /r/CODE checks it and sends
    // the visitor back here without ?code=. Form posts are never redirected.
    const saved = cleanAffCode(request.cookies.get(AFF_COOKIE)?.value);
    const contested = code !== null && saved !== null && saved !== code;
    if (contested && request.method === "GET") {
      const back = request.nextUrl.clone();
      back.searchParams.delete("code");
      if (landing.strip) back.searchParams.delete(SRC_PARAM);
      const check = new URL(`/r/${encodeURIComponent(code)}`, request.url);
      check.searchParams.set("to", back.pathname + back.search);
      return withLanding(NextResponse.redirect(check));
    }
    if (keepCode && !landing.strip) {
      const res = NextResponse.next();
      if (code && !contested) res.cookies.set(AFF_COOKIE, code, affCookieOptions);
      return withLanding(res);
    }
    // Store the tag on a redirect to the same page minus ?code= (and ?src=), because a
    // page that redirects on its own (/accounts does) would drop the cookie.
    const clean = request.nextUrl.clone();
    if (!keepCode) clean.searchParams.delete("code");
    if (landing.strip) clean.searchParams.delete(SRC_PARAM);
    const res = NextResponse.redirect(clean);
    if (code && !contested) res.cookies.set(AFF_COOKIE, code, affCookieOptions);
    return withLanding(res);
  }

  const hasSession =
    request.cookies.has("authjs.session-token") ||
    request.cookies.has("__Secure-authjs.session-token");

  if (!hasSession) {
    const login = new URL("/login", request.url);
    login.searchParams.set(
      "callbackUrl",
      request.nextUrl.pathname + request.nextUrl.search,
    );
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  // /admin is handled by the admin layout itself (it shows the login form when
  // signed out), so it's intentionally not matched here.
  // Pages only (no API, assets or files): the affiliate ?code= tagging runs
  // everywhere, the sign-in redirect only under /dashboard.
  matcher: ["/((?!api|_next/static|_next/image|.*\\..*).*)"],
};
