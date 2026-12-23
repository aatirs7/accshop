import { env } from "@/lib/env";
import { APPROVE_PATH } from "./paths";
import { READ, WRITE } from "./rules";

/**
 * Every public address of the connection, in one place. They come from
 * APP_URL and never from the request, so a made-up Host header changes nothing.
 */
export function urls() {
  const origin = new URL(env.APP_URL).origin;
  return {
    origin,
    resource: `${origin}/api/mcp`,
    metadata: `${origin}/.well-known/oauth-protected-resource/api/mcp`,
    authorize: `${origin}${APPROVE_PATH}`,
    token: `${origin}/api/connect/token`,
    register: `${origin}/api/connect/register`,
    revoke: `${origin}/api/connect/revoke`,
  };
}
const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };

export function resourceMetadata() {
  const u = urls();
  return Response.json(
    { resource: u.resource, authorization_servers: [u.origin], scopes_supported: [READ, WRITE], bearer_methods_supported: ["header"], resource_name: "ACCSHOPP purchasing" },
    { headers },
  );
}
export function serverMetadata() {
  const u = urls();
  return Response.json(
    {
      issuer: u.origin,
      authorization_endpoint: u.authorize,
      token_endpoint: u.token,
      registration_endpoint: u.register,
      revocation_endpoint: u.revoke,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"],
      scopes_supported: [READ, WRITE],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    },
    { headers },
  );
}
/** Sends the owner back to the app with an answer. */
export function backTo(redirectUri: string, answer: Record<string, string>, issuer: string) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries({ ...answer, iss: issuer })) if (v) u.searchParams.set(k, v);
  return u.toString();
}

/** Form or JSON, as text values only. */
export async function readForm(request: Request): Promise<URLSearchParams> {
  const raw = (await request.text()).slice(0, 20_000);
  if (!(request.headers.get("content-type") ?? "").includes("json")) return new URLSearchParams(raw);
  try {
    return new URLSearchParams(Object.entries(JSON.parse(raw) as object).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return new URLSearchParams();
  }
}
/**
 * ChatGPT may name itself only inside a signed statement. The name is all that
 * is read from it, and the signature is not relied on. The one-time code, PKCE
 * and the exact return address are what protect the exchange, as for any app
 * without a secret.
 */
export function clientIdOf(form: URLSearchParams): string {
  const plain = form.get("client_id");
  if (plain) return plain;
  try {
    const c = JSON.parse(Buffer.from((form.get("client_assertion") ?? "").split(".")[1], "base64url").toString("utf8")) as { sub?: unknown; iss?: unknown };
    return typeof c.sub === "string" && c.sub === c.iss ? c.sub : "";
  } catch {
    return "";
  }
}
