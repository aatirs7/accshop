import { requireAdminPage } from "@/lib/auth-helpers";
import Link from "next/link";
import { db } from "@/lib/db";
import { partners } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { PageHeader } from "@/components/crm/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { REVIEW_REASON_LABEL, attributionReview, type ReviewReason } from "@/lib/partners/attribution";

export const metadata = { title: "Older records to check" };
export const dynamic = "force-dynamic";

const ORDER: ReviewReason[] = [
  "hand_bulk_name_matches_one",
  "hand_bulk_name_matches_many",
  "manual_name_matches_partner",
  "site_source_without_partner",
  "site_bought_by_partner_login_unattributed",
  "site_partner_and_affiliate",
  "hand_bulk_no_partner",
];

/**
 * Read only. Records that might belong to a partner but carry no partner
 * id, so they are not in any partner's figures. Nothing here can change a
 * record; the owner decides what, if anything, to do about each one.
 */
export default async function PartnerReviewPage() {
  await requireAdminPage();
  const [candidates, list] = await Promise.all([
    attributionReview(db),
    db.select({ id: partners.id, businessName: partners.businessName }).from(partners),
  ]);
  const names = new Map(list.map((p) => [p.id, p.businessName]));
  const groups = ORDER.map((reason) => ({ reason, items: candidates.filter((c) => c.reason === reason) })).filter((g) => g.items.length);

  return (
    <div className="space-y-6">
      <PageHeader
        marker="partners"
        title="Older records to check"
        description="These records might belong to a partner, but no partner is stored on them, so they are not in any partner's figures. Nothing was matched or changed. This page is for reading only."
      />
      <div className="flex justify-center">
        <Link href="/admin/partners" className="text-sm text-muted-foreground hover:text-foreground">
          Back to Partners
        </Link>
      </div>
      {groups.length === 0 && <p className="text-center text-sm text-muted-foreground">Nothing to check.</p>}
      {groups.map((g) => (
        <Card key={g.reason}>
          <CardContent className="space-y-3 pt-6">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-sm font-medium">{REVIEW_REASON_LABEL[g.reason]}</p>
              <span className="font-mono text-xs text-muted-foreground">{g.items.length}</span>
            </div>
            <ul className="divide-y divide-border/60">
              {g.items.map((c) => (
                <li key={`${c.kind}:${c.id}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
                  <span>
                    <Link href={c.href} className="font-medium hover:underline">
                      {c.ref || c.name}
                    </Link>
                    <span className="ml-2 text-muted-foreground">{formatDate(c.at)}</span>
                    {c.possiblePartnerIds.length > 0 && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        looks like {c.possiblePartnerIds.map((id) => names.get(id) ?? "a partner").join(" or ")}
                      </span>
                    )}
                  </span>
                  <span className="text-muted-foreground">
                    {c.accounts != null && `${c.accounts} accounts, `}
                    {formatMoney(c.amountCents)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
