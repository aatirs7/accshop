import { updateSaleSource } from "@/actions/admin/sources";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { CHANNEL_LABEL, KNOWN_BY_LABEL, PLATFORM_LABEL, heardFrom, type Channel, type Platform } from "@/lib/sources/constants";
import { getSource, listTags, toDraft, type SaleRef } from "@/lib/sources/store";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SaleSourceForm } from "./sale-source-form";

/** Where one sale came from, on its order page, with a form to correct it. */
export async function SaleSourceCard({ sale }: { sale: SaleRef }) {
  const [row, tags] = await Promise.all([getSource(db, sale), listTags(db)]);
  const describe = (channel: string, platform: string | null, tag: string | null, at: Date | null) => {
    const label = tag ? tags.find((t) => t.tag === tag)?.label : null;
    const where = platform && platform !== "website" ? `, ${PLATFORM_LABEL[platform as Platform]}` : "";
    return `${CHANNEL_LABEL[channel as Channel]}${where}${label ? `, ${label}` : ""}${at ? `, ${formatDate(at)}` : ""}`;
  };
  const draft = row ? toDraft(row) : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Where this sale came from</CardTitle>
        <p className="text-sm text-muted-foreground">For your reports only. It never changes a price, a commission or who is credited.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {row && draft ? (
          <>
            <dl className="space-y-1 text-sm">
              <div>
                <dt className="inline text-muted-foreground">Counted as: </dt>
                <dd className="inline font-medium">{describe(row.lastChannel, row.lastPlatform, row.lastTag, row.lastAt)}</dd>
                {draft.channel !== "unknown" && <dd className="inline text-muted-foreground"> ({KNOWN_BY_LABEL[draft.knownBy].toLowerCase()})</dd>}
              </div>
              {row.firstChannel && (
                <div>
                  <dt className="inline text-muted-foreground">First seen: </dt>
                  <dd className="inline">{describe(row.firstChannel, row.firstPlatform, row.firstTag, row.firstAt)}</dd>
                </div>
              )}
              {row.heardFrom && (
                <div>
                  <dt className="inline text-muted-foreground">What the buyer said at checkout: </dt>
                  <dd className="inline">{heardFrom(row.heardFrom)?.label}</dd>
                </div>
              )}
            </dl>
            <SaleSourceForm key={row.setAt.getTime()} source={draft} tags={tags} save={updateSaleSource.bind(null, sale.kind, sale.id)} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Not recorded. This sale is from before sources were kept, and nothing is guessed.</p>
        )}
      </CardContent>
    </Card>
  );
}
