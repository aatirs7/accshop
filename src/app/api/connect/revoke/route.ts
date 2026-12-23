import { revokeToken } from "@/lib/connector/store";
import { readForm } from "@/lib/connector/urls";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Always 200, so it says nothing about which tokens exist. */
export async function POST(request: Request) {
  await revokeToken(db, (await readForm(request)).get("token"));
  return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
