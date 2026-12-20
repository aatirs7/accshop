/**
 * Read-only reconciliation of partner totals against the order tables.
 *
 *   npx tsx --env-file=.env.local scripts/reconcile-partner-attribution.ts [--review] [--json]
 *
 * Everything runs inside one READ ONLY transaction that is rolled back at
 * the end, so the database refuses any write and nothing is kept even if
 * one were attempted. Prints partner ids, counts and cents only: no names,
 * emails or customer data. --review also lists the older records to check
 * by id and reason code. Exit code 0 when everything matches, 1 when not.
 */
import { sql } from "drizzle-orm";
import { db, type Database } from "@/lib/db";
import { reconcilePartners, type ReconcileResult } from "@/lib/partners/reconcile";
import { attributionReview } from "@/lib/partners/attribution";

class Rollback extends Error {}

const args = new Set(process.argv.slice(2));
const usd = (c: number) => (c / 100).toFixed(2);

async function main() {
  let result: ReconcileResult | undefined;
  let review: Awaited<ReturnType<typeof attributionReview>> = [];
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      const res = (await tx.execute(sql`select current_setting('transaction_read_only') as ro`)) as unknown as { rows?: { ro: string }[] } | { ro: string }[];
      const ro = (Array.isArray(res) ? res : (res.rows ?? []))[0]?.ro;
      if (ro !== "on") throw new Error("Could not open a read-only transaction; stopping without reading anything.");
      result = await reconcilePartners(tx as unknown as Database);
      if (args.has("--review")) review = await attributionReview(tx as unknown as Database);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const r = result!;

  if (args.has("--json")) {
    console.log(JSON.stringify({ ...r, reviewItems: review.map(({ kind, id, reason, possiblePartnerIds, accounts, amountCents, at }) => ({ kind, id, reason, possiblePartnerIds, accounts, amountCents, at })) }, null, 2));
  } else {
    console.log("partner_id | link paid n/acc/usd | site partner-price paid n/acc/usd | referred paid n/acc/usd | unpaid links n/usd | match");
    for (const p of r.partners) {
      const f = p.app;
      console.log(
        [
          p.partnerId,
          `${f.linkPaidOrders}/${f.linkPaidAccounts}/${usd(f.linkPaidCents)}`,
          `${f.sitePaidOrders}/${f.sitePaidAccounts}/${usd(f.sitePaidCents)}`,
          `${f.referredPaidOrders}/${f.referredPaidAccounts}/${usd(f.referredPaidCents)}`,
          `${f.unpaidLinkOrders}/${usd(f.unpaidLinkCents)}`,
          p.match ? "OK" : `DIFF tables=${JSON.stringify(p.tables)}`,
        ].join(" | "),
      );
    }
    const g = r.global;
    console.log("");
    console.log(`paid link orders in revenue: ${g.recognisedPaidLinkOrders} (${usd(g.recognisedPaidLinkCents)})`);
    console.log(`  in partner paid figures:   ${g.attributedPaidLinkOrders} (${usd(g.attributedPaidLinkCents)})`);
    console.log(`  paid but under review:     ${g.paidUnderReviewOrders} (${usd(g.paidUnderReviewCents)})`);
    console.log(`link total vs revenue mismatches: ${g.linkTotalMismatches}`);
    console.log(`duplicate attributions: ${g.duplicateAttributions}`);
    console.log(`older records to check: ${JSON.stringify(r.review)}`);
    for (const c of review) console.log(`  ${c.kind} ${c.id} ${c.reason} possible=${c.possiblePartnerIds.join(",") || "none"} accounts=${c.accounts ?? "?"} usd=${usd(c.amountCents)}`);
    console.log("");
    console.log(r.ok ? "RESULT OK" : "RESULT MISMATCH");
  }
  process.exit(r.ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
