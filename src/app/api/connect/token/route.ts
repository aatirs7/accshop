import { isSecret, resourceOk } from "@/lib/connector/rules";
import { redeemCode, refreshGrant } from "@/lib/connector/store";
import { clientIdOf, readForm, urls } from "@/lib/connector/urls";
import { quiet } from "@/lib/connector/quiet";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store", "access-control-allow-origin": "*" };
const no = (error: string) => Response.json({ error }, { status: 400, headers });

export const POST = quiet(async (request: Request) => {
  const f = await readForm(request);
  const type = f.get("grant_type");
  if (type !== "authorization_code" && type !== "refresh_token") return no("unsupported_grant_type");
  const { resource } = urls();
  if (!resourceOk(f.get("resource"), resource)) return no("invalid_target");
  const code = type === "authorization_code";
  // Anything that is not shaped like one of our secrets never reaches the database.
  if (!isSecret(code ? "accshopp_code" : "accshopp_rt", f.get(code ? "code" : "refresh_token"))) return no("invalid_grant");
  const clientId = clientIdOf(f);
  const tokens = code
    ? await redeemCode(db, { code: f.get("code"), clientId, redirectUri: f.get("redirect_uri") ?? "", verifier: f.get("code_verifier") ?? "", resource }, new Date())
    : await refreshGrant(db, { token: f.get("refresh_token"), clientId, resource }, new Date());
  return tokens ? Response.json(tokens, { headers }) : no("invalid_grant");
});
