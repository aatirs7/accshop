import { ConnectorError } from "@/lib/connector/entries";
import { READ, WRITE, bearer } from "@/lib/connector/rules";
import { switchedOn, useGrant as takeGrant } from "@/lib/connector/store";
import { INSTRUCTIONS, runTool, toolList } from "@/lib/connector/tools";
import { urls } from "@/lib/connector/urls";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Purchasing records for the owner's own assistant. Every request carries a token the owner approved. */
const headers = { "access-control-allow-origin": "*", "access-control-expose-headers": "www-authenticate", "cache-control": "no-store" };

function refuse(given: boolean) {
  return Response.json(
    { error: "unauthorized" },
    { status: 401, headers: { ...headers, "www-authenticate": `Bearer resource_metadata="${urls().metadata}", scope="${READ} ${WRITE}"${given ? ', error="invalid_token"' : ""}` } },
  );
}
const off = () => Response.json({ error: "The connection is switched off." }, { status: 403, headers });
const answer = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result }, { headers });
const problem = (id: unknown, code: number, message: string) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
const said = (text: string, isError = false) => ({ content: [{ type: "text", text }], isError });

/** A database error's message repeats the query and its values, so only its kind is logged. */
function log(e: unknown) {
  const x = e as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  console.error("[connector]", String(x?.name ?? "Error"), String(x?.cause?.code ?? x?.code ?? ""));
}
const broken = () => Response.json({ error: "Something went wrong. Nothing was saved." }, { status: 500, headers });

export async function GET(request: Request) {
  try {
    if (!(await switchedOn(db))) return off();
  } catch (e) {
    log(e);
    return broken();
  }
  return bearer(request) ? new Response(null, { status: 405, headers: { ...headers, allow: "POST" } }) : refuse(false);
}

export async function POST(request: Request) {
  const now = new Date();
  let grant: Awaited<ReturnType<typeof takeGrant>>;
  try {
    if (!(await switchedOn(db))) return off();
    const token = bearer(request);
    if (!token) return refuse(request.headers.has("authorization"));
    grant = await takeGrant(db, token, urls().resource, now);
  } catch (e) {
    log(e);
    return broken();
  }
  if (!grant) return refuse(true);

  const raw = await request.text();
  if (raw.length > 200_000) return problem(null, -32600, "Too large");
  let m: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
  try {
    m = JSON.parse(raw);
  } catch {
    return problem(null, -32700, "Parse error");
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return problem(null, -32600, "Send one request at a time");
  if (m.id === undefined || m.id === null) return new Response(null, { status: 202, headers });
  if (grant === "too_many") return m.method === "tools/call" ? answer(m.id, said("Too many requests in one minute. Wait a moment.", true)) : problem(m.id, -32000, "Too many requests in one minute");

  switch (m.method) {
    case "initialize":
      return answer(m.id, {
        protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "ACCSHOPP purchasing", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return answer(m.id, {});
    case "tools/list":
      return answer(m.id, { tools: toolList(grant.write) });
    case "tools/call":
      try {
        return answer(m.id, said(JSON.stringify(await runTool(db, grant, m.params?.name, m.params?.arguments, now))));
      } catch (e) {
        // Only messages written for the owner leave the server.
        if (e instanceof ConnectorError) return answer(m.id, said(JSON.stringify({ problem: e.message, ...e.data }), true));
        log(e);
        return answer(m.id, said("That did not work. Try again. A preview is never saved twice.", true));
      }
    default:
      return problem(m.id, -32601, "Unknown method");
  }
}
