import type { Database } from "@/lib/db";
import { env } from "@/lib/env";
import { displayName } from "@/lib/support/discord";
import { deliveryOn } from "./config";
import { cleanLabel, isDiscordId } from "./text";

/**
 * "Sign in with Discord" for the claim page. It asks for `identify` only: an
 * id and a name, no email and no list of servers. The access it gives is used
 * once to read the id, then handed back. Nothing from it is stored or logged.
 */
export type DiscordIdentity = { id: string; name: string };

export interface IdentityProvider {
  authorizeUrl(state: string): string;
  /** Null when Discord does not vouch for the code. */
  identify(code: string): Promise<DiscordIdentity | null>;
}

export const claimRedirectUri = () => `${env.APP_URL.replace(/\/$/, "")}/api/claim/callback`;
export const discordSignInReady = () => Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);

const API = "https://discord.com/api/v10";

/** The only provider that reaches Discord. Null, so the page stays closed, while the switch is off or it is not set up. */
export async function discordIdentity(db: Database): Promise<IdentityProvider | null> {
  const id = env.DISCORD_CLIENT_ID;
  const secret = env.DISCORD_CLIENT_SECRET;
  if (!id || !secret || !(await deliveryOn(db, "claims"))) return null;
  const form = (body: Record<string, string>) => ({
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
    body: new URLSearchParams(body),
    cache: "no-store" as const,
  });
  return {
    authorizeUrl(state) {
      const q = new URLSearchParams({ client_id: id, response_type: "code", scope: "identify", redirect_uri: claimRedirectUri(), state });
      return `https://discord.com/oauth2/authorize?${q}`;
    },
    async identify(code) {
      try {
        const res = await fetch(`${API}/oauth2/token`, form({ grant_type: "authorization_code", code, redirect_uri: claimRedirectUri() }));
        if (!res.ok) return null;
        const token = ((await res.json()) as { access_token?: string }).access_token;
        if (!token) return null;
        const me = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const user = me.ok ? ((await me.json()) as { id?: string; username?: string; global_name?: string | null }) : null;
        await fetch(`${API}/oauth2/token/revoke`, form({ token, token_type_hint: "access_token" })).catch(() => null);
        if (!user || !isDiscordId(user.id)) return null;
        return { id: user.id, name: cleanLabel(displayName({ username: user.username ?? "", global_name: user.global_name })) };
      } catch {
        return null;
      }
    },
  };
}
