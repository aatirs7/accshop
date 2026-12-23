import { botUser, channelMessages, getChannel, guildChannels, guildMember, type DiscordChannel, type DiscordMessage } from "@/lib/support/discord";

/**
 * Everything ticket delivery may read from Discord: GET requests only, through
 * the support bot's own client, which waits when Discord says to slow down.
 * Tests hand in a stand-in with the same shape.
 */
export interface TicketReader {
  botUser(): Promise<{ id: string }>;
  guildChannels(guildId: string): Promise<DiscordChannel[]>;
  channel(channelId: string): Promise<DiscordChannel>;
  guildMember(guildId: string, userId: string): Promise<{ roles: string[]; user: { id: string; username: string; global_name?: string | null; bot?: boolean } }>;
  channelMessages(channelId: string, after?: string | null): Promise<DiscordMessage[]>;
}

export const liveReader: TicketReader = { botUser, guildChannels, channel: getChannel, guildMember, channelMessages };
