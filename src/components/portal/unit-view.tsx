import Link from "next/link";
import { UnitDetails } from "@/components/portal/unit-details";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { signInSteps } from "@/lib/inventory/shared";
import type { PortalUnit } from "@/lib/portal/workspace";

export type UnitShape = { fields: { field: string; label: string }[]; contactKind: string | null; codeMethod: string | null };

/** One unit's page, shared by the portal and the owner's preview. Holds no values either way. */
export function UnitView({ unit, shape, backHref, preview = false }: { unit: PortalUnit; shape: UnitShape; backHref: string; preview?: boolean }) {
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div className="text-center">
        <Link href={backHref} className="text-sm text-muted-foreground hover:text-foreground">
          Back to all units
        </Link>
        <h1 className="mt-3 font-display text-3xl font-medium text-brand-gold">
          Unit {unit.position}
          {unit.replacementFor !== null && ", replacement"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <span className="font-mono">{unit.orderRef}</span>, {unit.product}
        </p>
        <Badge variant="outline" className="mt-3">
          {unit.statusLabel}
        </Badge>
        <p className="mt-3 text-sm text-muted-foreground">
          {unit.receivedAt && `Received ${formatDate(unit.receivedAt)}`}
          {unit.warrantyEndsAt && `. 14 day warranty ends ${formatDate(unit.warrantyEndsAt)}`}
        </p>
      </div>
      <Card>
        <CardContent className="pt-6">
          <UnitDetails slotId={preview ? null : unit.id} fields={shape.fields} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-3 pt-6 text-center">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">How to sign in</p>
          <ol className="mx-auto max-w-md list-decimal space-y-1 pl-5 text-left text-sm">
            {signInSteps(shape.contactKind, shape.codeMethod).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
