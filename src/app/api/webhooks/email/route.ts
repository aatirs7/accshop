import { env } from "@/lib/env";
import { signedByService } from "@/lib/email/events";

export const dynamic = "force-dynamic";

/** Arrived and bounced reports from the email service. The signature is checked before anything else happens. */
export async function POST(req: Request): Promise<Response> {
  if (!env.RESEND_WEBHOOK_SECRET) return new Response("Not configured", { status: 503 });
  const body = await req.text();
  if (body.length > 100_000 || !signedByService(env.RESEND_WEBHOOK_SECRET, req.headers, body)) return new Response("Unauthorized", { status: 401 });
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const [{ db }, { recordArrival }, { sendPushToAdmins }] = await Promise.all([import("@/lib/db"), import("@/lib/email/events"), import("@/lib/push/send")]);
  const said = await recordArrival(db, event);
  if (said === "bounced") {
    try {
      await sendPushToAdmins({ title: "A delivery email bounced", body: "A buyer did not get their account link. Open Orders to see which.", url: "/admin/orders" });
    } catch (e) {
      console.error("[bounce alert]", e instanceof Error ? e.name : "failed");
    }
  }
  return new Response("ok");
}
