/**
 * The one message a ticket ever gets about a unit. Fixed wording, never
 * written by the AI. Ticket transcripts are kept and staff can read them, so it
 * says nothing about what is being delivered: no product, no order, no account
 * detail. The button's address is a place to sign in, not a key.
 */
export const NOTICE_BUTTON = "Open securely";

/** Shop Secrets x ACCSHOPP, with the partner's own name from its portal settings. */
export const coBrand = (partnerName: string) => `${partnerName} × ACCSHOPP`;

/** Partner names are set by an admin, but still can't mention anyone or format the message. */
const plain = (s: string) => s.replace(/[\\*_~`|<>@#[\]()]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Your partner";

export function noticeText(partnerName: string, recipientDiscordId: string): string {
  return [
    `<@${recipientDiscordId}> **${coBrand(plain(partnerName))}** has something ready for you.`,
    "Press the button and sign in with this Discord account. Nobody else can open it, and it stays open for 72 hours.",
    "Please keep anything you see there out of this ticket.",
  ].join("\n");
}

export type Notice = {
  content: string;
  /** Only the chosen student is notified, whatever the text says. */
  allowed_mentions: { parse: []; users: [string] };
  components: { type: 1; components: { type: 2; style: 5; label: string; url: string }[] }[];
  /** Discord drops a repeat of the same nonce for a few minutes, so one retry by the client is still one message. */
  nonce: string;
  enforce_nonce: true;
};

export function buildNotice(input: { partnerName: string; recipientDiscordId: string; url: string; nonce: string }): Notice {
  return {
    content: noticeText(input.partnerName, input.recipientDiscordId),
    allowed_mentions: { parse: [], users: [input.recipientDiscordId] },
    components: [{ type: 1, components: [{ type: 2, style: 5, label: NOTICE_BUTTON, url: input.url }] }],
    nonce: input.nonce,
    enforce_nonce: true,
  };
}
