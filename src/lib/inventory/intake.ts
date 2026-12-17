import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { CredentialPayload } from "@/lib/crypto/credentials";
import { codeAccessLabel, contactLabel, type SecretField } from "@/lib/inventory/shared";

export * from "@/lib/inventory/shared";

/**
 * Supplier intake rules for stock accounts. Pure functions only (no DB), so
 * validation, duplicate detection and masking can be unit tested.
 *
 * Every account needs:
 * - a username (reference only, students never sign in with it),
 * - the account password (the TikTok login password),
 * - an email OR a phone number (what the student signs in with),
 * - a way to read the verification code: a code retrieval link OR the
 *   password of the dedicated mailbox. One-time codes themselves are never
 *   asked for, fetched or stored.
 */

export type ContactKind = "email" | "phone";
export type CodeMethod = "code_link" | "mailbox_password";

export interface IntakeRowInput {
  username: string;
  accountPassword: string;
  contact: string;
  codeMethod: string;
  codeLink?: string;
  mailboxPassword?: string;
  mailboxConfirmed: boolean;
}

export interface ValidIntakeRow {
  username: string;
  accountPassword: string;
  contact: string;
  contactKind: ContactKind;
  codeMethod: CodeMethod;
  /** The code link or the mailbox password, whichever codeMethod says. */
  codeAccess: string;
}

export type RowValidation =
  | { ok: true; row: ValidIntakeRow }
  | { ok: false; errors: string[] };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_CHARS_RE = /^\+?[\d\s().-]+$/;

export function detectContactKind(contact: string): ContactKind {
  return contact.includes("@") ? "email" : "phone";
}

export function normalizeUsername(v: string): string {
  return v.trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
}

export function normalizeEmail(v: string): string {
  const [local, domain] = v.trim().toLowerCase().split("@");
  if (!domain) return v.trim().toLowerCase();
  // name+tag@ reaches the same inbox as name@, so it is the same mailbox.
  return `${local.split("+")[0]}@${domain}`;
}

export function normalizePhone(v: string): string {
  const digits = v.replace(/\D/g, "");
  // Bare 10-digit numbers are taken as US numbers so 555... and +1555... match.
  return digits.length === 10 ? `1${digits}` : digits;
}

export function normalizeContact(v: string): string {
  return detectContactKind(v) === "email" ? normalizeEmail(v) : normalizePhone(v);
}

const rowSchema = z.object({
  username: z.string().trim().max(100),
  accountPassword: z.string().max(200),
  contact: z.string().trim().max(200),
  codeMethod: z.string(),
  codeLink: z.string().trim().max(1000).optional().default(""),
  mailboxPassword: z.string().max(200).optional().default(""),
  mailboxConfirmed: z.boolean(),
});

/** Checks one row and returns every problem with it, in plain words. */
export function validateIntakeRow(input: unknown): RowValidation {
  const parsed = rowSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: ["This row is incomplete or too long."] };
  const r = parsed.data;
  const errors: string[] = [];

  if (!r.username) errors.push("Add the username (reference only).");
  if (!r.accountPassword.trim()) errors.push("Add the account password.");

  let contactKind: ContactKind = "email";
  if (!r.contact) {
    errors.push("Add the email or the phone number the account signs in with.");
  } else {
    contactKind = detectContactKind(r.contact);
    if (contactKind === "email" && !EMAIL_RE.test(r.contact)) {
      errors.push("The email doesn't look right.");
    }
    if (contactKind === "phone") {
      const digits = r.contact.replace(/\D/g, "");
      if (!PHONE_CHARS_RE.test(r.contact) || digits.length < 10 || digits.length > 15) {
        errors.push("The phone number doesn't look right. Use 10 to 15 digits.");
      }
    }
  }

  let codeAccess = "";
  if (r.codeMethod === "code_link") {
    let url: URL | null = null;
    try {
      url = new URL(r.codeLink);
    } catch {
      url = null;
    }
    if (!r.codeLink) errors.push("Add the code retrieval link.");
    else if (!url || url.protocol !== "https:") {
      errors.push("The code retrieval link must start with https://.");
    }
    codeAccess = r.codeLink;
  } else if (r.codeMethod === "mailbox_password") {
    if (r.contact && contactKind === "phone") {
      errors.push("A mailbox password only works with an email. For a phone number, add a code retrieval link.");
    }
    if (!r.mailboxPassword.trim()) errors.push("Add the email inbox password.");
    else if (r.mailboxPassword === r.accountPassword) {
      errors.push("The email inbox password is the same as the account password. Check you put each in the right box.");
    }
    codeAccess = r.mailboxPassword;
  } else {
    errors.push("Pick how the verification code is reached: code link or email inbox password.");
  }

  if (!r.mailboxConfirmed) {
    errors.push("Confirm the email or phone is dedicated to this account and transfers with it.");
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    row: {
      username: r.username,
      accountPassword: r.accountPassword,
      contact: r.contact,
      contactKind,
      codeMethod: r.codeMethod as CodeMethod,
      codeAccess,
    },
  };
}

// ---------------------------------------------------------------------------
// Fingerprints for duplicate checks
// ---------------------------------------------------------------------------

function fingerprintKey(): Buffer {
  const raw = process.env.CREDENTIAL_KEY_V1;
  if (!raw) throw new Error("Missing CREDENTIAL_KEY_V1");
  // A separate key derived from the credential key, so the HMACs can't be
  // used against the encryption itself.
  return createHash("sha256").update(`stock-identity:${raw}`).digest();
}

function hmac(kind: string, normalized: string): string {
  return createHmac("sha256", fingerprintKey()).update(`${kind}:${normalized}`).digest("hex");
}

export function usernameHash(username: string): string {
  return hmac("u", normalizeUsername(username));
}

export function contactHash(contact: string): string {
  return hmac("c", normalizeContact(contact));
}

export interface Identity {
  usernameHash: string;
  contactHash: string;
}

export interface ExistingIdentity extends Identity {
  id: string;
}

export type DuplicateVerdict =
  | { kind: "new" }
  | { kind: "flag"; reason: string; matchIds: string[] }
  | { kind: "block"; reason: string };

/**
 * Decides, for each row in a batch, whether it is new, a duplicate to block,
 * or a partial match to save and flag for review.
 *
 * - Same username or same email/phone as an earlier row in the batch: blocked.
 * - Same username AND same email/phone as an existing account: blocked.
 * - Only one of the two matches an existing account: saved, flagged.
 */
export function classifyDuplicates(
  batch: Identity[],
  existing: ExistingIdentity[],
): DuplicateVerdict[] {
  const seenU = new Map<string, number>();
  const seenC = new Map<string, number>();
  return batch.map((row, i) => {
    const earlierU = seenU.get(row.usernameHash);
    const earlierC = seenC.get(row.contactHash);
    if (!seenU.has(row.usernameHash)) seenU.set(row.usernameHash, i);
    if (!seenC.has(row.contactHash)) seenC.set(row.contactHash, i);
    if (earlierU !== undefined) {
      return { kind: "block", reason: `Same username as account ${earlierU + 1} in this list.` };
    }
    if (earlierC !== undefined) {
      return { kind: "block", reason: `Same email or phone as account ${earlierC + 1} in this list.` };
    }

    const exact = existing.find(
      (e) => e.usernameHash === row.usernameHash && e.contactHash === row.contactHash,
    );
    if (exact) return { kind: "block", reason: "This account was already submitted." };

    const sameU = existing.filter((e) => e.usernameHash === row.usernameHash);
    const sameC = existing.filter((e) => e.contactHash === row.contactHash);
    if (sameU.length || sameC.length) {
      const parts = [
        sameU.length ? "same username" : null,
        sameC.length ? "same email or phone" : null,
      ].filter(Boolean);
      return {
        kind: "flag",
        reason: `Possible duplicate: ${parts.join(" and ")} as another account already on file.`,
        matchIds: [...new Set([...sameU, ...sameC].map((e) => e.id))],
      };
    }
    return { kind: "new" };
  });
}

// ---------------------------------------------------------------------------
// Encrypted payload, field access and masking
// ---------------------------------------------------------------------------

export function buildStockPayload(row: ValidIntakeRow): CredentialPayload {
  return {
    fields: [
      { label: "Username", value: row.username },
      { label: "Account password", value: row.accountPassword },
      { label: contactLabel(row.contactKind), value: row.contact },
      { label: codeAccessLabel(row.codeMethod), value: row.codeAccess },
    ],
  };
}

/**
 * Reads one field out of a decrypted stock payload. Handles both the new
 * four-field layout and legacy rows (Username, Password, Email).
 */
export function readStockField(payload: CredentialPayload, field: SecretField): string | null {
  const byLabel = (...labels: string[]) =>
    payload.fields.find((f) => labels.includes(f.label))?.value ?? null;
  switch (field) {
    case "username":
      return byLabel("Username");
    case "accountPassword":
      return byLabel("Account password", "Password");
    case "contact":
      return byLabel("Email", "Phone number");
    case "codeAccess":
      return byLabel("Code retrieval link", "Email inbox password");
  }
}

