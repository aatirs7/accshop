/** Where one send stands. Pure, so the workspace and the pages can share it. */
export type SendState = "selected" | "notifying" | "notified" | "claimed" | "failed" | "expired" | "revoked";

/** Sent or being sent, not opened yet. */
export const LIVE_STATES = ["selected", "notifying", "notified"] as const;

/** What a send is now: a row past its time reads as expired before anything has marked it so. */
export function effectiveState(d: { state: string; expiresAt: Date }, now: Date): SendState {
  const s = d.state as SendState;
  return (LIVE_STATES as readonly string[]).includes(s) && d.expiresAt.getTime() <= now.getTime() ? "expired" : s;
}
