"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  approveStockAccount,
  copyAllStockSecrets,
  rejectStockAccount,
  revealStockSecret,
  setStockCheck,
} from "@/actions/admin/inventory";
import { deleteStockAccount } from "@/actions/admin/catalog";
import { copyFromServer } from "@/lib/copy-from-server";
import { MASK } from "@/lib/inventory/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

type Checks = { accessVerified: boolean; shopEligible: boolean; inboxPrivacy: boolean; device: boolean };

function SecretField({ id, field, label }: { id: string; field: string; label: string }) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchValue = async (mode: "reveal" | "copy") => {
    const r = await revealStockSecret(id, field, mode);
    if (!r.ok) {
      toast.error(r.error);
      return null;
    }
    return r.value;
  };

  return (
    <div>
      <p className="text-xs uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <code className={`min-w-0 flex-1 break-all rounded-md border border-border/60 bg-background px-3 py-2 font-mono text-sm ${value && value.length > 24 ? "basis-full sm:basis-0" : ""}`}>
          {value ?? MASK}
        </code>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            if (value != null) return setValue(null);
            setBusy(true);
            setValue(await fetchValue("reveal"));
            setBusy(false);
          }}
        >
          {value != null ? "Hide" : "Reveal"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const ok = await copyFromServer(() => fetchValue("copy"));
            setBusy(false);
            if (ok) toast.success("Copied");
          }}
        >
          Copy
        </Button>
      </div>
    </div>
  );
}

/** One press copies every detail of the account that is open, labelled line by line. Nothing is shown on screen. */
function CopyAll({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="border-t border-border/60 pt-4 text-center">
      <Button
        className="h-11 w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const ok = await copyFromServer(async () => {
            const r = await copyAllStockSecrets(id);
            if (r.ok) return r.value;
            toast.error(r.error);
            return null;
          });
          setBusy(false);
          if (ok) toast.success("Copied all details for this account");
        }}
      >
        {busy ? "Copying" : "Copy all"}
      </Button>
      <p className="mt-2 text-xs text-muted-foreground">Copies every field above for this account only, with its labels.</p>
    </div>
  );
}

export function StockReview({
  id,
  fields,
  status,
  used,
  checks,
  checkLabels,
}: {
  id: string;
  fields: { field: string; label: string }[];
  status: string;
  used: boolean;
  checks: Checks;
  checkLabels: Record<keyof Checks, string>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const underReview = !used && (status === "pending" || status === "legacy_unverified");
  const allChecked = Object.values(checks).every(Boolean);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(success);
        router.refresh();
      } else toast.error(r.error ?? "Something went wrong.");
    });

  return (
    <>
      <Card>
        <CardContent className="space-y-4 pt-6">
          <p className="text-center text-xs text-muted-foreground">Hidden by default. Each reveal or copy is recorded (who, when, which field), never the value.</p>
          {fields.map((f) => (
            <SecretField key={f.field} id={id} field={f.field} label={f.label} />
          ))}
          <CopyAll id={id} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <p className="text-center text-xs uppercase tracking-wider text-muted-foreground">Review checklist</p>
          <div className="space-y-2">
            {(Object.keys(checkLabels) as (keyof Checks)[]).map((k) => (
              <label key={k} className="flex min-h-11 items-center gap-3 rounded-md border border-border/60 px-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={checks[k]}
                  disabled={!underReview || pending}
                  onChange={(e) => run(() => setStockCheck(id, k, e.target.checked), "Saved")}
                />
                {checkLabels[k]}
              </label>
            ))}
          </div>

          {underReview && (
            <Button
              className="h-11 w-full"
              disabled={!allChecked || pending}
              onClick={() => run(() => approveStockAccount(id), "Approved. It now counts as ready stock.")}
            >
              {allChecked ? "Approve" : "Tick all four checks to approve"}
            </Button>
          )}

          {!used && status !== "rejected" && (
            <div className="space-y-2 border-t border-border/60 pt-4">
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason for rejecting (internal, the supplier doesn't see it)"
                rows={2}
              />
              <Button
                variant="destructive"
                className="h-11 w-full"
                disabled={pending || reason.trim().length < 3}
                onClick={() => run(() => rejectStockAccount(id, reason), "Rejected")}
              >
                {status === "approved" ? "Pull from stock and reject" : "Reject"}
              </Button>
            </div>
          )}

          {!used && status === "rejected" && (
            <Button
              variant="outline"
              className="h-11 w-full"
              disabled={pending}
              onClick={() => {
                if (!window.confirm("Delete this rejected account for good?")) return;
                startTransition(async () => {
                  const r = await deleteStockAccount(id);
                  if (r.ok) {
                    toast.success("Deleted");
                    router.push("/admin/inventory");
                  } else toast.error(r.error);
                });
              }}
            >
              Delete rejected account
            </Button>
          )}
        </CardContent>
      </Card>
    </>
  );
}
