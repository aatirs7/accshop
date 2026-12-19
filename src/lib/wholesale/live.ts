import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { sendPushToAdmins } from "@/lib/push/send";
import { createBlitzWholesaleCheckout, getBlitzOrderStatus } from "@/lib/payments/blitz";
import { checkWholesaleOrder, sweepWholesaleOrders, type ConfirmResult, type Deps, type WholesaleSweep } from "./store";

/**
 * The wholesale rules wired to the real database and to Blitz, through the
 * same server-side key and the same two Blitz calls the site checkout uses.
 */
export function liveDeps(): Deps {
  return {
    appUrl: env.APP_URL,
    provider: {
      createCheckout: (input) => createBlitzWholesaleCheckout(input),
      getStatus: (orderId) => getBlitzOrderStatus(orderId),
    },
  };
}

/**
 * Admin alerts, once per outcome. These go to the admins' own devices only;
 * nothing is sent to the buyer. The alert names the order code and the
 * amount, never the link or an email address.
 */
async function alertAdmins(bulkSaleId: string, r: ConfirmResult) {
  const url = `/admin/allocations/bulk/${bulkSaleId}`;
  try {
    if (r.kind === "paid") {
      await sendPushToAdmins({ title: `Wholesale paid: ${formatMoney(r.totalCents)}`, body: `${r.orderCode} is paid.`, url });
    }
    if ((r.kind === "review" && r.fresh) || (r.kind === "paid" && r.alsoReview)) {
      await sendPushToAdmins({ title: "Check a wholesale payment", body: `${r.orderCode} needs a look. The payment was not counted.`, url });
    }
  } catch (e) {
    console.error("[wholesale] admin alert failed:", e instanceof Error ? e.message : e);
  }
}

/** Check one wholesale order against Blitz (return page and the admin's Check payment). */
export async function checkWholesaleLive(bulkSaleId: string): Promise<ConfirmResult> {
  const r = await checkWholesaleOrder(db, bulkSaleId, liveDeps());
  await alertAdmins(bulkSaleId, r);
  return r;
}

/** Check every wholesale order that could still receive money (webhook and hourly sweep). */
export async function sweepWholesaleLive(cap = 40): Promise<Omit<WholesaleSweep, "results">> {
  const deps = liveDeps();
  const { results, ...out } = await sweepWholesaleOrders(db, deps, cap, async (id, r) => alertAdmins(id, r));
  void results;
  return out;
}
