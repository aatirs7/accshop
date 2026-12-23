import { DiscordError } from "./discord";

/** Small helpers for reading Discord politely, shared by the ticket preview and ticket delivery. */

/** What went wrong, for the log: never a name, an id or an address. */
export const failure = (e: unknown) => (e instanceof DiscordError ? `Discord answered ${e.status}` : e instanceof Error ? e.name : "unknown");

/** Discord limits how fast people may be looked up, so lookups wait for each other. */
export function inTurn() {
  let last: Promise<unknown> = Promise.resolve();
  return <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = last.then(fn, fn);
    last = next.catch(() => {});
    return next;
  };
}

/** When a Discord id was made, in ms. */
export const born = (id: string) => Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000));

export async function pool<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = await fn(list[k]);
    }
  }));
  return out;
}
