import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdminPage } from "@/lib/auth-helpers";
import { db } from "@/lib/db";
import { products, stockAccounts, suppliers, users } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { UnitCostForm } from "@/components/admin/account-slot";
import { CHECK_LABELS, STATUS_LABEL, codeAccessLabel, contactLabel, signInSteps } from "@/lib/inventory/shared";
import { StockReview } from "@/components/admin/stock-review";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crm/page-header";

function formatDateTime(d: Date) {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }).format(d) + " New York time";
}

export default async function StockAccountPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;

  // Explicit columns: never the ciphertext. Secrets come one at a time
  // through the audited reveal action.
  const [row] = await db
    .select({
      id: stockAccounts.id,
      hint: stockAccounts.fingerprint,
      reviewStatus: stockAccounts.reviewStatus,
      used: stockAccounts.used,
      contactKind: stockAccounts.contactKind,
      codeMethod: stockAccounts.codeMethod,
      batchId: stockAccounts.batchId,
      flagged: stockAccounts.flagged,
      flagReason: stockAccounts.flagReason,
      mailboxConfirmed: stockAccounts.mailboxConfirmed,
      checkAccessVerified: stockAccounts.checkAccessVerified,
      checkShopEligible: stockAccounts.checkShopEligible,
      checkInboxPrivacy: stockAccounts.checkInboxPrivacy,
      checkDevice: stockAccounts.checkDevice,
      reviewedAt: stockAccounts.reviewedAt,
      rejectionReason: stockAccounts.rejectionReason,
      unitCostCents: stockAccounts.unitCostCents,
      supplierDefaultCostCents: suppliers.defaultCostCents,
      createdAt: stockAccounts.createdAt,
      supplierName: suppliers.name,
      productName: products.name,
      reviewerName: users.name,
      reviewerEmail: users.email,
    })
    .from(stockAccounts)
    .innerJoin(suppliers, eq(suppliers.id, stockAccounts.supplierId))
    .innerJoin(products, eq(products.id, stockAccounts.productId))
    .leftJoin(users, eq(users.id, stockAccounts.reviewedByUserId))
    .where(eq(stockAccounts.id, id))
    .limit(1);
  if (!row) notFound();

  const legacy = row.reviewStatus === "legacy_unverified";
  const fields = [
    { field: "username", label: "Username (reference only)" },
    { field: "contact", label: legacy ? "Email" : contactLabel(row.contactKind) },
    { field: "accountPassword", label: "Account password (TikTok login)" },
    ...(legacy ? [] : [{ field: "codeAccess", label: codeAccessLabel(row.codeMethod) }]),
  ];

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        marker="inventory"
        back={{ href: "/admin/inventory", label: "Inventory" }}
        title={<span className="font-mono">{row.hint ?? "•••"}</span>}
        meta={
          <>
            {row.supplierName} · {row.productName} · added {formatDate(row.createdAt)}
          </>
        }
        action={
          <>
            <Badge variant="outline">{row.used ? "Assigned" : STATUS_LABEL[row.reviewStatus]}</Badge>
            {row.flagged && <Badge variant="destructive">Flagged</Badge>}
          </>
        }
      />

      {row.flagged && row.flagReason && (
        <p className="rounded-md border border-destructive/40 px-3 py-2 text-center text-sm text-destructive">{row.flagReason}</p>
      )}
      {legacy && (
        <p className="rounded-md border border-border/60 px-3 py-2 text-center text-sm text-muted-foreground">
          Loaded before review existed. It has no code access on file, so check how the code is reached before approving.
        </p>
      )}

      <Card>
        <CardContent className="space-y-3 pt-6 text-center">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">How the student signs in</p>
          <ol className="mx-auto max-w-md list-decimal space-y-1 pl-5 text-left text-sm">
            {signInSteps(row.contactKind ?? (legacy ? "email" : null), row.codeMethod).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">Codes are entered by hand at sign-in. They are never fetched or stored here.</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-2 pt-6 text-center text-sm">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Unit cost</p>
          <p>
            {row.unitCostCents != null
              ? formatMoney(row.unitCostCents)
              : row.supplierDefaultCostCents != null
                ? `${formatMoney(row.supplierDefaultCostCents)} (supplier default)`
                : "Not set. Set it before assigning this account to an order."}
          </p>
          {!row.used && (
            <UnitCostForm
              stockId={row.id}
              initialDollars={row.unitCostCents != null ? String(row.unitCostCents / 100) : ""}
            />
          )}
          <p className="text-xs text-muted-foreground">Carried onto the order when assigned, and charged as the actual cost of a replacement.</p>
        </CardContent>
      </Card>

      <StockReview
        id={row.id}
        fields={fields}
        status={row.reviewStatus}
        used={row.used}
        checks={{
          accessVerified: row.checkAccessVerified,
          shopEligible: row.checkShopEligible,
          inboxPrivacy: row.checkInboxPrivacy,
          device: row.checkDevice,
        }}
        checkLabels={CHECK_LABELS}
      />

      <Card>
        <CardContent className="space-y-1 pt-6 text-center text-sm text-muted-foreground">
          <p>Dedicated email or phone confirmed by supplier: {row.mailboxConfirmed ? "yes" : "no"}</p>
          {row.batchId && <p className="font-mono text-xs">Batch {row.batchId}</p>}
          {row.reviewedAt && (
            <p>
              {row.reviewStatus === "rejected" ? "Rejected" : "Approved"} by {row.reviewerName ?? row.reviewerEmail ?? "an admin"} on{" "}
              {formatDateTime(row.reviewedAt)}
            </p>
          )}
          {row.rejectionReason && <p>Reason (internal): {row.rejectionReason}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
