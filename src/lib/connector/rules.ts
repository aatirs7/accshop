import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { APPROVE_PATH } from "./paths";

/**
 * The sign-in rules for the owner's own assistant. No database here, so each
 * one is tested on its own.
 */
export const ACCESS_MS = 3600_000;
export const REFRESH_MS = 30 * 86_400_000;
export const CODE_MS = 5 * 60_000;
export const PREVIEW_MS = 10 * 60_000;
export const PER_MINUTE = 60;
export const READ = "purchasing.read";
export const WRITE = "purchasing.write";

type Prefix = "accshopp_at" | "accshopp_rt" | "accshopp_code" | "accshopp_app" | "accshopp_preview";
export const newSecret = (p: Prefix) => `${p}_${randomBytes(32).toString("base64url")}`;
export const isSecret = (p: Prefix, s: unknown): s is string => typeof s === "string" && new RegExp(`^${p}_[A-Za-z0-9_-]{43}$`).test(s);
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** One text for one value, whatever order its keys come back from the database in. */
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};
/** PKCE, S256 only. */
export const isChallenge = (s: string) => /^[A-Za-z0-9_-]{43}$/.test(s);
export const pkceOk = (verifier: string, challenge: string) =>
  /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier) && same(createHash("sha256").update(verifier).digest("base64url"), challenge);

const HOSTS = new Set(["chatgpt.com", "chat.openai.com"]);
const parse = (s: string) => {
  try {
    return new URL(s);
  } catch {
    return null;
  }
};
/** Where a sign-in may send the owner back to: ChatGPT, over https, and nowhere else. */
export function redirectOk(uri: string): boolean {
  const u = parse(uri);
  return !!u && u.protocol === "https:" && HOSTS.has(u.hostname) && !u.port && !u.username && !u.password && !u.hash;
}
/** An app may describe itself at an address. Only ChatGPT's own hosts are ever fetched. */
export const isDocumentId = (id: string) => id.startsWith("https://");
export const documentOk = (id: string) => redirectOk(id) && new URL(id).pathname.length > 1;
/** A token is only good for this one server. */
export const resourceOk = (given: string | null | undefined, expected: string) => !given || given.replace(/\/+$/, "") === expected;

export const scopesOf = (write: boolean) => (write ? `${READ} ${WRITE}` : READ);
export const bearer = (r: Request) => {
  const t = /^Bearer\s+(\S+)$/i.exec(r.headers.get("authorization") ?? "")?.[1];
  return isSecret("accshopp_at", t) ? t : null;
};

/** After signing in, the owner goes back to the approval page and nowhere else. */
export const nextOk = (s: unknown): s is string => typeof s === "string" && s.length < 3000 && s.startsWith(`${APPROVE_PATH}?`) && !/[\s\\]/.test(s);
