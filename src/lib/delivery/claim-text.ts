/** Every page a student can land on, in plain words. None of them says what the unit is. */
export type ClaimState = "signin" | "ready" | "claimed" | "wrong" | "left" | "expired" | "ended" | "closed" | "unavailable" | "limit" | "busy" | "invalid";

export const CLAIM_TEXT: Record<ClaimState, { title: string; body: string }> = {
  signin: { title: "Something is ready for you", body: "Sign in with the Discord account you use in the server. We only read your Discord name and ID, to check it was sent to you." },
  ready: { title: "This is for you", body: "Your Discord account matches. Your details open here and nowhere else." },
  claimed: { title: "You already opened this", body: "You can open it again here while your access lasts. Save the details somewhere safe." },
  wrong: { title: "Different Discord account", body: "This was sent to a different Discord account. Sign in with the account that was mentioned in the ticket." },
  left: { title: "You are not in the server", body: "This Discord account is not in the server any more. Join it again with the same account, then open this page again." },
  expired: { title: "This link has expired", body: "It was not opened in time. Ask in your ticket and your team can send it again." },
  ended: { title: "This link was stopped", body: "It can't be opened any more. If your ticket has a newer message, use the button on that one. Otherwise ask in your ticket." },
  closed: { title: "Your access has ended", body: "You opened this before, and the time to open it again has passed. If you still need something, ask in your ticket." },
  unavailable: { title: "Not available right now", body: "This can't be opened at the moment. Ask in your ticket and your team will check it." },
  limit: { title: "Opened many times", body: "This was opened many times in the last hour. Try again later." },
  busy: { title: "Discord is not answering", body: "We could not check your Discord account just now. Nothing was used up. Try again in a minute." },
  invalid: { title: "This link does not work", body: "Open it again with the button in your ticket, so the whole address comes along." },
};

/** States where signing in (again, or as someone else) is the next step. */
export const CLAIM_SIGN_IN: ClaimState[] = ["signin", "wrong"];
/** States where the details can be asked for. */
export const CLAIM_OPENABLE: ClaimState[] = ["ready", "claimed", "busy"];
