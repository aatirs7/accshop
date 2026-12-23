/** Inventory intake helpers safe to use in the browser (no crypto, no DB). */

export const MAX_BATCH_ROWS = 25;

export const SECRET_FIELDS = ["username", "accountPassword", "contact", "codeAccess"] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];

export function codeAccessLabel(method: string | null): string {
  if (method === "mailbox_password") return "Email inbox password";
  if (method === "code_link") return "Code retrieval link";
  return "Code access";
}

export function contactLabel(kind: string | null): string {
  if (kind === "phone") return "Phone number";
  if (kind === "email") return "Email";
  return "Email or phone";
}

/**
 * The sign-in details one stock account carries, in the order they are shown.
 * `label` is for the screen, `copyLabel` for pasted text. Older stock loaded
 * before review existed has no code access on file.
 */
export function stockFieldsFor(row: { reviewStatus: string; contactKind: string | null; codeMethod: string | null }) {
  const legacy = row.reviewStatus === "legacy_unverified";
  const contact = legacy ? "Email" : contactLabel(row.contactKind);
  const code = codeAccessLabel(row.codeMethod);
  return [
    { field: "username" as SecretField, label: "Username (reference only)", copyLabel: "Username" },
    { field: "contact" as SecretField, label: contact, copyLabel: contact },
    { field: "accountPassword" as SecretField, label: "Account password (TikTok login)", copyLabel: "Account password" },
    ...(legacy ? [] : [{ field: "codeAccess" as SecretField, label: code, copyLabel: code }]),
  ];
}

/**
 * The text Copy all puts on the clipboard: one label per line. It opens with a
 * plain heading because text that starts with "Username:" has the shape of a
 * link (word, colon), and phones then store and paste the whole block as one
 * long link without line breaks.
 */
export function copyAllText(rows: { label: string; value: string }[]): string {
  return ["Account details", ...rows.map((r) => `${r.label}: ${r.value}`)].join("\n");
}

/** What the admin sees before revealing: never derived from the value. */
export const MASK = "••••••••";

/** Short hint of a username for lists (last 4 characters only). */
export function usernameHint(username: string): string {
  return username.length > 4 ? `…${username.slice(-4)}` : "•••";
}

/**
 * Student sign-in steps, always in this order: 1) email or phone,
 * 2) verification code by the applicable method, 3) account password.
 * The username is reference only and is not a sign-in step.
 */
export function signInSteps(contactKind: string | null, codeMethod: string | null): string[] {
  const who = contactKind === "phone" ? "phone number" : contactKind === "email" ? "email" : "email or phone number";
  const code =
    codeMethod === "mailbox_password"
      ? "Enter the verification code. Get it by signing in to the email inbox with the email inbox password."
      : codeMethod === "code_link"
        ? "Enter the verification code. Get it by opening the code retrieval link."
        : "Enter the verification code, using the code link or the email inbox.";
  return [`Enter the ${who}.`, code, "Enter the account password."];
}

export const STATUS_LABEL: Record<string, string> = {
  pending: "Pending verification",
  legacy_unverified: "Older stock, not checked",
  approved: "Approved",
  rejected: "Rejected",
};

export const CHECK_LABELS = {
  accessVerified: "Access verified (signed in with the steps above)",
  shopEligible: "Shop eligibility confirmed",
  inboxPrivacy: "Inbox and privacy reviewed",
  device: "Device reviewed",
} as const;
