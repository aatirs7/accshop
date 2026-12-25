import { z } from "zod";

/**
 * Forecasts the owner keeps in ASID, read when the Overview opens. Nothing is
 * saved here, nothing makes an order or a purchase, and the kinds are listed
 * apart. ASID sends numbers and days, no names. The key is the one the two
 * apps already share.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const n = z.number().int().min(0).max(100_000);
const shape = z.object({
  v: z.literal(1),
  generatedAt: z.string().datetime(),
  today: day,
  kinds: z.array(z.object({ kind: z.string().max(40), label: z.string().max(60), units: n.nullable(), lines: n, unknownLines: n, oldLines: n, asOf: day.nullable(), needBy: day.nullable() })).max(10),
});
export type AsidDemand = z.infer<typeof shape>;

const ADDRESS = "https://asid-workspace.vercel.app/api/feeds/demand";

/** Null when ASID is not connected, did not answer in time or answered in a form we don't know. Never a guess. */
export async function readDemand(secret: string | undefined, read: typeof fetch = fetch): Promise<AsidDemand | null> {
  if (!secret || secret.length < 32) return null;
  try {
    const r = await read(ADDRESS, { headers: { authorization: `Bearer ${secret}` }, redirect: "error", signal: AbortSignal.timeout(4000), next: { revalidate: 300 } } as RequestInit);
    if (!r.ok) return null;
    const p = shape.safeParse(await r.json());
    return p.success ? p.data : null;
  } catch {
    return null;
  }
}

/** Lines with something in them, and how many accounts that is if every one of them comes. Null: no number is known. */
export function expected(d: AsidDemand): { lines: AsidDemand["kinds"]; units: number | null; unknown: number } {
  const lines = d.kinds.filter((k) => k.lines > 0);
  const known = lines.filter((k) => k.units !== null);
  return { lines, units: known.length ? known.reduce((t, k) => t + k.units!, 0) : null, unknown: lines.reduce((t, k) => t + k.unknownLines, 0) };
}

/** Accounts missing if every forecast becomes an order: what is owed and expected, less what is ready and on its way. */
export const shortBy = (p: { stillToDeliver: number; assignedUndelivered: number; readyStock: number; supplierUnitsOwed: number }, units: number) =>
  Math.max(0, p.stillToDeliver - p.assignedUndelivered + units - p.readyStock - p.supplierUnitsOwed);
