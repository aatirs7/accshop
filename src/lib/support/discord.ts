import { env } from "@/lib/env";

/**
 * Minimal Discord REST client for the support bot (no gateway, no SDK).
 * Every call is made as the bot account "ACCSHOPP Support", never as a person.
 */
const API = "https://discord.com/api/v10";

export interface DiscordChannel {
  id: string;
  type: number; // 0 text, 4 category
  name: string;
  parent_id?: string | null;
  last_message_id?: string | null;
  permission_overwrites?: { id: string; type: number; allow: string; deny: string }[];
}

export interface DiscordAttachment {
  id: string;
  filename: string;
  url: string;
  content_type?: string;
  size: number;
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  attachments: DiscordAttachment[];
  embeds: { title?: string; description?: string }[];
  mentions: { id: string; username: string; global_name?: string | null; bot?: boolean }[];
  type: number;
  /** Buttons. Only our own ticket notices carry any (src/lib/delivery/notice.ts). */
  components?: { type: number; components?: { type: number; style?: number; url?: string }[] }[];
}

export class DiscordError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const botConfigured = () => !!env.DISCORD_BOT_TOKEN;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = env.DISCORD_BOT_TOKEN?.trim();
  if (!token) throw new DiscordError(0, "DISCORD_BOT_TOKEN is not set");
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json", "User-Agent": "DiscordBot (accshopp-support, 1.0)" },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    if (res.status === 429) {
      const j = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await new Promise((r) => setTimeout(r, Math.min(5, j.retry_after ?? 1) * 1000 + 100));
      continue;
    }
    if (!res.ok) throw new DiscordError(res.status, `${method} ${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (res.status === 204 ? null : await res.json()) as T;
  }
  throw new DiscordError(429, `${method} ${path} rate limited`);
}

export const botUser = () => call<{ id: string; username: string }>("GET", "/users/@me");
export const botGuilds = () => call<{ id: string; name: string }[]>("GET", "/users/@me/guilds");
export const guildChannels = (guildId: string) => call<DiscordChannel[]>("GET", `/guilds/${guildId}/channels`);
export const guildRoles = (guildId: string) => call<{ id: string; name: string; managed: boolean }[]>("GET", `/guilds/${guildId}/roles`);
export const guildMember = (guildId: string, userId: string) =>
  call<{ roles: string[]; nick?: string | null; user: { id: string; username: string; global_name?: string | null; bot?: boolean } }>("GET", `/guilds/${guildId}/members/${userId}`);

/** One channel by id. 404: it is gone. 403: it exists and the bot may not see it. */
export const getChannel = (channelId: string) => call<DiscordChannel>("GET", `/channels/${channelId}`);

/** Messages after `after` (oldest first), or the latest 100 when `after` is empty. */
export async function channelMessages(channelId: string, after?: string | null): Promise<DiscordMessage[]> {
  const q = after ? `?after=${after}&limit=100` : "?limit=100";
  const msgs = await call<DiscordMessage[]>("GET", `/channels/${channelId}/messages${q}`);
  return msgs.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

/** Post as the bot. Mentions are disabled so a reply can never ping @everyone or a role. */
export const sendMessage = (channelId: string, content: string) =>
  call<DiscordMessage>("POST", `/channels/${channelId}/messages`, { content: content.slice(0, 2000), allowed_mentions: { parse: [] } });

/** Post one ready-made message body as the bot. Used only by the ticket notice sender, which sets its own mention rules. */
export const postMessage = (channelId: string, body: Record<string, unknown>) => call<DiscordMessage>("POST", `/channels/${channelId}/messages`, body);

/** Direct message a person as the bot (opens or reuses the DM channel). Mentions disabled. */
export async function dmUser(userId: string, content: string): Promise<void> {
  const dm = await call<{ id: string }>("POST", "/users/@me/channels", { recipient_id: userId });
  await sendMessage(dm.id, content);
}

export const displayName = (a: { username: string; global_name?: string | null }) => a.global_name || a.username;
