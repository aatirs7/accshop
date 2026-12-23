import { registerApp } from "@/lib/connector/store";
import { quiet } from "@/lib/connector/quiet";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store", "access-control-allow-origin": "*" };

/** Open by design while the switch is on: it grants nothing until the owner approves while signed in. */
export const POST = quiet(async (request: Request) => {
  const raw = await request.text();
  let body: unknown = null;
  try {
    body = raw.length < 20_000 ? JSON.parse(raw) : null;
  } catch {}
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers });
  const app = await registerApp(db, body as Record<string, unknown>, new Date());
  if (app === "off") return Response.json({ error: "access_denied", error_description: "The connection is switched off." }, { status: 403, headers });
  if (app === "busy") return Response.json({ error: "slow_down" }, { status: 429, headers });
  if (app === "invalid") return Response.json({ error: "invalid_redirect_uri" }, { status: 400, headers });
  return Response.json(
    { client_id: app.clientId, client_name: app.name, redirect_uris: app.redirectUris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
    { status: 201, headers },
  );
});
