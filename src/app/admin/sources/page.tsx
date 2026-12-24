import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/format";
import { overviewParts } from "@/lib/admin/dashboard";
import { parseMetricsRange, rangeLabel } from "@/lib/admin/metrics-range";
import { paymentMethodLabel } from "@/lib/payments/app-rails";
import { CHANNEL_LABEL, PLATFORM_LABEL } from "@/lib/sources/constants";
import { heardAnswers, saleFacts, splitSources, type BuyerType, type ChannelKey, type Figures, type PayKey, type RepeatStatus } from "@/lib/sources/report";
import { listTags } from "@/lib/sources/store";
import { SRC_PARAM } from "@/lib/sources/touch";
import { setSourceTagActive } from "@/actions/admin/sources";
import { FunnelCard } from "@/components/admin/funnel-card";
import { funnel } from "@/lib/admin/funnel";
import { ActionButton } from "@/components/admin/action-button";
import { MetricsRangePicker } from "@/components/admin/metrics-range-picker";
import { SourceTagForm } from "@/components/admin/source-tag-form";
import { CopyLinkButton } from "@/components/admin/wholesale";
import { PageHeader } from "@/components/crm/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sale sources" };

const channelLabel = (c: ChannelKey) => (c === "not_recorded" ? "Not recorded" : CHANNEL_LABEL[c]);
const BUYER: Record<BuyerType, string> = { retail: "Retail", wholesale: "Wholesale", older: "Older sales, not split" };
const REPEAT: Record<RepeatStatus, string> = { new: "First paid order", repeat: "Bought before", unknown: "Unknown, no account", older: "Older sales, not split" };
const payLabel = (k: PayKey) => (k === "unknown" ? "Unknown" : k === "older" ? "Older sales, not split" : k === "blitz" ? "Card" : paymentMethodLabel(k));

function FigureTable({ first, rows, total }: { first: string; rows: ({ key: string; label: string } & Figures)[]; total?: Figures }) {
  const cells = (f: Figures) => (
    <>
      <TableCell className="text-right">{f.sales}</TableCell>
      <TableCell className="text-right">{formatMoney(f.revenueCents)}</TableCell>
      <TableCell className="text-right">{formatMoney(f.contributionCents)}</TableCell>
    </>
  );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{first}</TableHead>
          <TableHead className="text-right">Sales</TableHead>
          <TableHead className="text-right">Revenue</TableHead>
          <TableHead className="text-right">Profit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>{r.label}</TableCell>
            {cells(r)}
          </TableRow>
        ))}
        {total && (
          <TableRow className="font-medium">
            <TableCell>Total</TableCell>
            {cells(total)}
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

/** Tracked links, and sales by where they came from. The totals are the Overview's own. */
export default async function SourcesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const params = await searchParams;
  const range = parseMetricsRange({ ...params, range: params.range ?? "month" });
  const window = { from: range.from, to: range.to };
  const [parts, tags, steps] = await Promise.all([overviewParts(db, [window, {}]), listTags(db), funnel(db, window)]);
  const facts = await saleFacts(db, parts.fresh);
  const heard = await heardAnswers(db, parts.fresh, window);
  const s = splitSources(parts.fresh, parts.legacy[0], window, facts);
  const allTime = new Map(splitSources(parts.fresh, parts.legacy[1], {}, facts).tags.map((t) => [t.tag, t.sales]));
  const linkBase = `${env.APP_URL}/accounts?${SRC_PARAM}=`;
  const pct = (n: number) => (s.sales ? `${Math.round((n / s.sales) * 100)}%` : "0%");

  return (
    <div className="space-y-8">
      <PageHeader
        marker="sale sources"
        title="Sale sources"
        description="Where your sales come from. For your reports only: it never changes a price, a commission or who is credited."
      />
      <MetricsRangePicker preset={range.preset} fromDay={range.fromDay} toDay={range.toDay} basePath="/admin/sources" />

      <FunnelCard f={steps} from={range.from} label={rangeLabel(range)} tagLabels={new Map(tags.map((t) => [t.tag, t.label]))} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sales by last source, {rangeLabel(range)}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {s.sales} {s.sales === 1 ? "sale" : "sales"}. Unknown: {s.unknownSales} ({pct(s.unknownSales)}). Not recorded: {s.notRecordedSales} ({pct(s.notRecordedSales)}).
          </p>
        </CardHeader>
        <CardContent>
          {s.channels.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sales in this period.</p>
          ) : (
            <FigureTable
              first="Source"
              rows={s.channels.map((c) => ({
                ...c,
                key: `${c.channel}|${c.platform}`,
                label: `${channelLabel(c.channel)}${c.platform && c.platform !== "website" ? `, ${PLATFORM_LABEL[c.platform]}` : ""}`,
              }))}
              total={s}
            />
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Each sale is counted once, by the last source seen before it. Sales from before sources were kept stay as not recorded. Profit is before card fees and overhead, as on the Overview. A row with no sales is a replacement paid for on an earlier sale.
          </p>
        </CardContent>
      </Card>

      {s.sales > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">First source seen</CardTitle>
              <p className="text-sm text-muted-foreground">Another view of the same sales. Don&apos;t add it to the list above.</p>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead className="text-right">Sales</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.firstTouch.map((f) => (
                    <TableRow key={`${f.channel}|${f.platform}`}>
                      <TableCell>
                        {channelLabel(f.channel)}
                        {f.platform && f.platform !== "website" ? `, ${PLATFORM_LABEL[f.platform]}` : ""}
                      </TableCell>
                      <TableCell className="text-right">{f.sales}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Retail or wholesale</CardTitle>
            </CardHeader>
            <CardContent>
              <FigureTable first="Buyer" rows={s.buyerTypes.map((r) => ({ ...r, label: BUYER[r.key] }))} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">New or repeat</CardTitle>
            </CardHeader>
            <CardContent>
              <FigureTable first="Buyer" rows={s.repeat.map((r) => ({ ...r, label: REPEAT[r.key] }))} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">How they paid</CardTitle>
            </CardHeader>
            <CardContent>
              <FigureTable first="Method" rows={s.paymentMethods.map((r) => ({ ...r, label: payLabel(r.key) }))} />
            </CardContent>
          </Card>
          {heard.length > 0 && (
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">What buyers said at checkout</CardTitle>
                <p className="text-sm text-muted-foreground">
                  Their own answer, not checked. A tracked link, a code or a partner price always wins. The answer is the source only when nothing better is known.
                </p>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Answer</TableHead>
                      <TableHead className="text-right">Sales</TableHead>
                      <TableHead className="text-right">Used as source</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {heard.map((h) => (
                      <TableRow key={h.key}>
                        <TableCell>{h.label}</TableCell>
                        <TableCell className="text-right">{h.sales}</TableCell>
                        <TableCell className="text-right">{h.counted}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">New tracked link</CardTitle>
          <p className="text-sm text-muted-foreground">Make one for each LIVE, post or campaign and share that link. A sale that comes through it is counted for it.</p>
        </CardHeader>
        <CardContent>
          <SourceTagForm linkBase={linkBase} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your tracked links</CardTitle>
        </CardHeader>
        <CardContent>
          {tags.length === 0 ? (
            <p className="text-sm text-muted-foreground">No links yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>For</TableHead>
                  <TableHead className="text-right">Sales, all time</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {tags.map((t) => (
                  <TableRow key={t.tag}>
                    <TableCell>
                      <span className="font-medium">{t.label}</span>
                      <span className="block font-mono text-xs text-muted-foreground">{t.tag}</span>
                    </TableCell>
                    <TableCell>
                      {CHANNEL_LABEL[t.channel]}
                      {t.platform ? `, ${PLATFORM_LABEL[t.platform]}` : ""}
                    </TableCell>
                    <TableCell className="text-right">{allTime.get(t.tag) ?? 0}</TableCell>
                    <TableCell>
                      {t.active ? (
                        <Badge variant="outline" className="border-brand-success/40 text-brand-success">On</Badge>
                      ) : (
                        <Badge variant="outline" className="text-muted-foreground">Off</Badge>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <CopyLinkButton url={`${linkBase}${t.tag}`} variant="ghost" />
                      <ActionButton action={setSourceTagActive.bind(null, t.tag, !t.active)} variant="ghost" successText={t.active ? "Link is off" : "Link is on"}>
                        {t.active ? "Turn off" : "Turn on"}
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Turning a link off stops counting new sales for it. The link still opens the shop.</p>
        </CardContent>
      </Card>
    </div>
  );
}
