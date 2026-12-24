import type { Funnel } from "@/lib/admin/funnel";
import { FUNNEL_LABEL } from "@/lib/admin/funnel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const FROM_VISITS = new Set(["shop", "product", "checkout"]);
const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" });

/** From the first page to a delivered order. Counts only: no rate is shown, because a few visits prove nothing. */
export function FunnelCard({ f, from, label, tagLabels }: { f: Funnel; from?: Date; label: string; tagLabels: Map<string, string> }) {
  // Visits were not counted before this day, so a period that starts earlier is only partly known.
  const partly = f.countingSince !== null && (!from || from < f.countingSince);
  const devices = [["all", "All"], ["phone", "Phone"], ["computer", "PC"], ["unknown", "Unknown"]] as const;
  const name = (s: Funnel["sources"][number]) => (s.tag ? (tagLabels.get(s.tag) ?? `Link ${s.tag}, not on your list`) : s.source === "ref" ? "Affiliate link" : s.source === "direct" ? "Typed the address" : "Unknown");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">From visit to delivery, {label}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {f.countingSince === null
            ? "No visits counted yet, so the first three steps are unknown."
            : partly
              ? `Visits are counted since ${day.format(f.countingSince)}. Before that they are unknown.`
              : "Visits and orders in the same period."}{" "}
          {f.buyers} {f.buyers === 1 ? "person" : "people"} pressed Buy. {f.inquiries} wholesale {f.inquiries === 1 ? "inquiry" : "inquiries"} came in.
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Step</TableHead>
              {devices.map(([k, l]) => (
                <TableHead key={k} className="text-right">
                  {l}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {f.steps.map(({ step, count }) => (
              <TableRow key={step}>
                <TableCell>{FUNNEL_LABEL[step]}</TableCell>
                {devices.map(([k]) => (
                  <TableCell key={k} className="text-right tabular-nums">
                    {FROM_VISITS.has(step) && f.countingSince === null ? "Unknown" : count[k]}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {f.sources.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Came from</TableHead>
                <TableHead className="text-right">Visits</TableHead>
                <TableHead className="text-right">Checkout</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {f.sources.map((s) => (
                <TableRow key={`${s.source}|${s.tag}`}>
                  <TableCell>{name(s)}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.visits}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.checkouts}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="text-xs text-muted-foreground">
          A visit is one browser tab, counted once for each step. Buy, payment and delivery come from the orders made in this period, so they are attempts, not visits. Left out: robots, browsers that ask not to be tracked, anyone signed in as admin, and orders by your test buyer. Your own visits count when you are signed out. Payment links and sales typed in by hand never pass the shop, so they are not here.
        </p>
      </CardContent>
    </Card>
  );
}
