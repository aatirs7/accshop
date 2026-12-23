import type { DiscordChannel, DiscordMessage } from "@/lib/support/discord";

/**
 * A stand-in for Discord at the level of web requests, so the real client,
 * notice sender and sign-in run unchanged and nothing leaves the machine.
 * Every person, channel and message in it is made up.
 */
const VIEW = "1024";
type Person = { id: string; username: string; global_name?: string | null; bot?: boolean; roles: string[]; inServer: boolean };
type Rule = { id: string; type: number; allow: string; deny: string };
export type FakeChannel = DiscordChannel & { hidden?: boolean; permission_overwrites: Rule[] };

/** A Discord style id made at `at`, so its age reads right. */
let seq = 0;
export const snowflake = (at: number) => String(((BigInt(Math.floor(at)) - BigInt(1420070400000)) << BigInt(22)) + BigInt(++seq));

export class FakeDiscord {
  readonly guild = "100000000000000001";
  readonly bot = "100000000000000900";
  readonly king = "100000000000000901";
  readonly team = "100000000000000700";
  readonly botRole = "100000000000000701";
  people = new Map<string, Person>();
  channels = new Map<string, FakeChannel>();
  messages = new Map<string, DiscordMessage[]>();
  codes = new Map<string, string>();
  /** Bodies of every message posted, in order. */
  sent: { channelId: string; body: Record<string, unknown> }[] = [];
  requests: string[] = [];
  /** Answers a request before the normal handling: a Response, or a thrown error for a dropped line. */
  intercept: ((method: string, path: string) => Response | null | undefined | Promise<Response | null | undefined>) | null = null;
  /** Runs after a message was accepted and before the caller hears back. Throw to lose the answer. */
  afterPost: ((messageId: string) => void | Promise<void>) | null = null;

  constructor() {
    this.person(this.bot, "Shop Helper", { bot: true, roles: [this.team, this.botRole] });
    this.person(this.king, "Ticket King", { bot: true });
  }

  person(id: string, username: string, over: Partial<Person> = {}) {
    this.people.set(id, { id, username, global_name: null, bot: false, roles: [], inServer: true, ...over });
    return id;
  }

  category(id: string, name = `Category ${id}`) {
    this.channels.set(id, { id, type: 4, name, permission_overwrites: [] });
    return id;
  }

  /** A private ticket opened by Ticket King for one student. */
  ticket(input: { id?: string; name: string; category: string; student: string; at?: number; mentions?: string[]; opening?: boolean }) {
    const id = input.id ?? snowflake(input.at ?? Date.now() - 86_400_000);
    this.channels.set(id, {
      id,
      type: 0,
      name: input.name,
      parent_id: input.category,
      permission_overwrites: [
        { id: this.guild, type: 0, allow: "0", deny: VIEW },
        { id: this.team, type: 0, allow: VIEW, deny: "0" },
        { id: this.king, type: 1, allow: VIEW, deny: "0" },
        { id: input.student, type: 1, allow: VIEW, deny: "0" },
      ],
    });
    this.messages.set(id, []);
    if (input.opening !== false) this.say(id, this.king, "Welcome", { mentions: input.mentions ?? [input.student], at: Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000)) + 1000 });
    return id;
  }

  allow(channelId: string, personId: string) {
    this.channels.get(channelId)!.permission_overwrites.push({ id: personId, type: 1, allow: VIEW, deny: "0" });
  }

  /** Private on Claim: the team role loses the ticket and the claimer gets it. */
  claimPrivately(channelId: string, staffId: string, botKeepsAccess = true) {
    const c = this.channels.get(channelId)!;
    c.permission_overwrites = c.permission_overwrites.filter((o) => o.id !== this.team);
    this.allow(channelId, staffId);
    c.hidden = !botKeepsAccess;
  }

  say(channelId: string, author: string, content: string, over: { mentions?: string[]; at?: number; attachments?: DiscordMessage["attachments"]; components?: DiscordMessage["components"] } = {}) {
    const user = (id: string) => {
      const p = this.people.get(id)!;
      return { id: p.id, username: p.username, global_name: p.global_name, bot: p.bot };
    };
    const at = over.at ?? Date.now();
    const m: DiscordMessage = { id: snowflake(at), channel_id: channelId, content, timestamp: new Date(at).toISOString(), author: user(author), attachments: over.attachments ?? [], embeds: [], mentions: (over.mentions ?? []).map(user), type: 0, ...(over.components ? { components: over.components } : {}) };
    this.messages.get(channelId)!.push(m);
    this.channels.get(channelId)!.last_message_id = m.id;
    return m;
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = init.method ?? "GET";
    if (url.host !== "discord.com") throw new Error("Blocked: only the stand-in for Discord may be reached");
    const path = url.pathname.replace("/api/v10", "");
    this.requests.push(`${method} ${path}`);
    const early = await this.intercept?.(method, path);
    if (early) return early;
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const no = (status: number) => json({ message: "no" }, status);
    const auth = String((init.headers as Record<string, string> | undefined)?.Authorization ?? "");
    const pub = (p: Person) => ({ id: p.id, username: p.username, global_name: p.global_name, bot: p.bot });

    if (path === "/oauth2/token" && method === "POST") {
      const id = this.codes.get(String((init.body as URLSearchParams).get("code")));
      return id ? json({ access_token: `access-${id}` }) : no(400);
    }
    if (path === "/oauth2/token/revoke") return json({});
    if (path === "/users/@me") return json(pub(this.people.get(auth.startsWith("Bearer access-") ? auth.slice(14) : this.bot)!));
    if (path === "/users/@me/guilds") return json([{ id: this.guild, name: "Made up server" }]);

    let m = /^\/guilds\/(\d+)\/channels$/.exec(path);
    if (m) return json([...this.channels.values()].filter((c) => !c.hidden));
    m = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(path);
    if (m) {
      const p = this.people.get(m[2]);
      return p?.inServer ? json({ roles: p.roles, user: pub(p) }) : no(404);
    }
    m = /^\/channels\/(\d+)$/.exec(path);
    if (m) {
      const c = this.channels.get(m[1]);
      return !c ? no(404) : c.hidden ? no(403) : json(c);
    }
    m = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (m) {
      const c = this.channels.get(m[1]);
      if (!c) return no(404);
      if (c.hidden) return no(403);
      if (method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        this.sent.push({ channelId: c.id, body });
        const users = ((body.allowed_mentions as { users?: string[] })?.users ?? []).filter((id) => this.people.has(id));
        const posted = this.say(c.id, this.bot, String(body.content), { mentions: users, components: body.components as DiscordMessage["components"] });
        await this.afterPost?.(posted.id);
        return json(posted);
      }
      const after = url.searchParams.get("after");
      const list = this.messages.get(c.id)!.filter((x) => !after || BigInt(x.id) > BigInt(after));
      return json(after ? list.slice(0, 100) : list.slice(-100));
    }
    return no(404);
  };
}
