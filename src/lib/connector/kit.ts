import type { Db } from "@/lib/purchasing/store";
import type { Database } from "@/lib/db";
import type { Group } from "./rules";

/** What every kind of entry shares. The engine in entries.ts runs them all the same way. */

/** A message written for the owner. Only these leave the server. */
export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** What was saved: row ids for the receipt, and one audit row each. */
export type Saved = {
  ids: { type: string; id: string }[];
  /** Purchasing: the orders the totals are shown for. */
  orderIds: string[];
  reference?: string;
  warnings: string[];
  audits: { action: string; entityType: string; entityId: string; metadata: Record<string, string | number | boolean | null> }[];
};

/** One answer of a kind: what the owner is shown before and after. */
export type Run<S, T> = { before: T; after: T; saved: Saved; subject: S };

/**
 * One kind of entry. `open` locks the records and reads who it is about,
 * `state` is everything the result depends on, `totals` is what the owner is
 * shown, `apply` is the real save. Everything here runs inside a transaction
 * that a preview rolls back, so none of it may email, notify, revalidate a
 * page or read through another connection.
 */
export type Kind<E extends { action: string }, S, T> = {
  /** "write" is the purchasing permission a connection is approved with; the rest are switched on one by one. */
  needs: "write" | Group;
  open: (tx: Db, e: E) => Promise<S>;
  state: (tx: Db, e: E, s: S) => Promise<unknown>;
  totals: (tx: Db, s: S, saved: Saved | null, e: E) => Promise<T>;
  apply: (tx: Db, e: E, s: S, userId: string, key: string) => Promise<Saved>;
  describe: (db: Database, e: E, r: Run<S, T>) => Promise<string[]>;
  /** Added to the receipt. */
  receipt?: (e: E) => Record<string, string>;
};

export function must<T extends object>(r: ({ ok: true; already?: boolean } & T) | { ok: false; error: string }): T {
  if (!r.ok) throw new ConnectorError(r.error);
  // Every key here is new, so "already saved" means it was done some other way.
  if (r.already) throw new ConnectorError("That is already recorded. Nothing was saved.");
  return r;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
