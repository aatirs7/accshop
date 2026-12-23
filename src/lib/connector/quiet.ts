/** A database error's message repeats the query and its values, so only its kind is logged. */
export function logKind(e: unknown) {
  const x = e as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  console.error("[connector]", String(x?.name ?? "Error"), String(x?.cause?.code ?? x?.code ?? ""));
}

/** A sign-in address that answers a failure without saying anything about it. */
export const quiet = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
  try {
    return await handler(request);
  } catch (e) {
    logKind(e);
    return Response.json({ error: "server_error" }, { status: 500, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
  }
};
