import { z } from "zod";
import type { Database } from "@/lib/db";
import { dollarsToCents } from "@/lib/purchasing/math";
import type { Entry } from "./entries";
import { ConnectorError } from "./kit";

/** How a tool is written down, and the few shapes they all share. */
export const PREPARE = "Saves nothing: it returns a preview with totals before and after, which ends after 10 minutes.";

export const id = z.string().trim().min(1).max(64);
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-24");
export const dollars = z.union([z.string().max(20), z.number()]).describe('US dollars, like "1050" or "1050.50"');
export const limit = z.number().int().min(1).max(100).default(30);
/** Trimmed, on one line, without control characters. */
export const text = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/[\p{C}\s]+/gu, " ").trim() || null)
    .nullish()
    .transform((s) => s ?? null);
/** Free text that will be stored. A login or someone's contact details never belong in it. */
const CONTACT = /\S+@\S+\.\S+|\b(pass(word|code)?|pwd|recovery code|2fa)\b\s*(is\b|[:=])|(?:\+?\d[\s().-]*){10,}/i;
const NO_CONTACT = "Leave out logins, passwords, emails and phone numbers.";
const clean = (s: string) => s.replace(/[\p{C}\s]+/gu, " ").trim();
export const safeText = (max: number, min = 1) =>
  z
    .string()
    .max(max)
    .transform(clean)
    .refine((s) => s.length >= min, "Write a few words.")
    .refine((s) => !CONTACT.test(s), NO_CONTACT)
    .describe(`Plain words, for the owner's records. ${NO_CONTACT}`);
export const words = (max: number) =>
  safeText(max)
    .nullish()
    .transform((s) => s ?? null);
export const reason = safeText(500, 3);
/** An amount that may be zero or below, for a profit. */
export const signedCents = (v: string | number, what: string) => {
  const s = String(v).trim();
  if (/^-?\$?0*(\.0{0,2})?$/.test(s) && /0/.test(s)) return 0;
  return s.startsWith("-") ? -cents(s.slice(1), what) : cents(s, what);
};
export const cents = (v: string | number, what: string) => {
  const c = dollarsToCents(String(v));
  if (c === null) throw new ConnectorError(`${what} must be a positive amount in US dollars with at most two decimals, like 1050.50.`);
  return c;
};

export type Tool = {
  description: string;
  input: z.ZodObject;
  read?: (db: Database, a: never) => Promise<unknown>;
  prepare?: (a: never) => Entry;
  confirm?: true;
};
export const read = <S extends z.ZodObject>(description: string, input: S, run: (db: Database, a: z.output<S>) => Promise<unknown>): Tool => ({ description, input, read: run as Tool["read"] });
export const entry = <S extends z.ZodObject>(description: string, input: S, make: (a: z.output<S>) => Entry): Tool => ({ description: `${description} ${PREPARE}`, input, prepare: make as Tool["prepare"] });
