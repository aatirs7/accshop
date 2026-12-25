/** The plain words for each thing that can happen on the buyer's private page. */
export type AccessNote = "wrong" | "limit" | "mail" | "offline" | "locked" | "unavailable" | "sent";

export const ACCESS_NOTE: Record<AccessNote, string> = {
  wrong: "That code is not right, or it ran out. Check the newest email, or ask for another code.",
  limit: "That is a lot of tries in one hour. Wait a little, then try again.",
  mail: "We could not send the code just now. Try again in a minute.",
  offline: "We could not reach the site. Check your connection and try again.",
  locked: "For your safety the page closed after 30 minutes. Ask for a new code to open it again.",
  unavailable: "We could not show this account. Write to us and we will help.",
  sent: "Code sent. It can take a minute to arrive. Check your spam folder too.",
};

export const CLOSED: Record<"invalid" | "ended" | "expired", { title: string; body: string }> = {
  invalid: { title: "This link is not complete", body: "Open it straight from the button in our email. If you copied it, copy the whole link." },
  ended: { title: "This link has ended", body: "If we sent you a newer email, use the link in that one. Otherwise write to us and we will help." },
  expired: { title: "This link ran out", body: "Write to us from the email on your order and we will send a new one. Your warranty dates do not change." },
};
