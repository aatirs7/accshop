"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { addManualOrder, updateManualOrder } from "@/actions/admin/manual-orders";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SourceDraft, TagOption } from "@/lib/sources/constants";
import { SourceFields } from "./source-fields";

function todayInputValue(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** An already-logged manual order, as the edit form needs it. */
export type ManualOrderEntry = {
  id: string;
  customerName: string;
  soldOn: string; // YYYY-MM-DD
  amountCents: number;
  /** Null when the profit was left blank. */
  profitCents: number | null;
  notes: string | null;
  accounts: number | null;
  supplierId: string | null;
  /** Logged before per-account stock: its profit is kept as typed, so there is nothing to estimate. */
  older: boolean;
  /** Null: from before sources were recorded. */
  source: SourceDraft | null;
};

export type SupplierOption = { id: string; name: string; defaultCostCents: number | null };

const centsToInput = (cents: number) => (cents / 100).toFixed(2);

/**
 * Manual entry for a single order taken outside of checkout: name, date,
 * amount, how many accounts and, optionally, the supplier and the profit. On success the form clears and the Overview refreshes so the new
 * revenue shows up in the stat cards straight away. Pass `entry` to edit an
 * order that was already logged instead of adding a new one.
 */
export function ManualOrderForm(props: {
  entry?: ManualOrderEntry;
  onSaved?: () => void;
  suppliers: SupplierOption[];
  /** The owner's tracked links. */
  tags: TagOption[];
}) {
  const { entry, onSaved, suppliers, tags } = props;
  // A saved form starts over at Unknown.
  const [round, setRound] = useState(0);
  const older = entry?.older ?? false;
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  return (
    <form
      ref={formRef}
      action={(fd) =>
        startTransition(async () => {
          const r = entry
            ? await updateManualOrder(entry.id, fd)
            : await addManualOrder(fd);
          if (r.ok) {
            toast.success(entry ? "Order updated" : "Order added");
            if (!entry) {
              formRef.current?.reset();
              setRound((n) => n + 1);
            }
            router.refresh();
            onSaved?.();
          } else {
            toast.error(r.error);
          }
        })
      }
      className={
        entry
          ? "grid gap-4 sm:grid-cols-2"
          : "grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
      }
    >
      <div className={entry ? "sm:col-span-2" : "sm:col-span-2 lg:col-span-1"}>
        <Label className="text-xs" htmlFor={fid("name")}>Name</Label>
        <Input
          id={fid("name")}
          name="customerName"
          required
          placeholder="Customer name"
          defaultValue={entry?.customerName}
          className="mt-1"
        />
      </div>
      <div>
        <Label className="text-xs" htmlFor={fid("date")}>Date</Label>
        <Input
          id={fid("date")}
          name="soldOn"
          type="date"
          required
          defaultValue={entry?.soldOn ?? todayInputValue()}
          className="mt-1"
        />
      </div>
      <div>
        <Label className="text-xs" htmlFor={fid("amount")}>Amount ($)</Label>
        <Input
          id={fid("amount")}
          name="amount"
          type="number"
          min={0}
          step="0.01"
          required
          placeholder="0.00"
          defaultValue={entry ? centsToInput(entry.amountCents) : undefined}
          className="mt-1"
        />
        <p className="mt-1 text-xs text-muted-foreground">
          What the customer paid you.
        </p>
      </div>
      {!older && (
        <>
          <div>
            <Label className="text-xs" htmlFor={fid("accounts")}>Accounts sold</Label>
            <Input
              id={fid("accounts")}
              name="accounts"
              type="number"
              min={1}
              max={500}
              step={1}
              required
              defaultValue={entry?.accounts ?? 1}
              className="mt-1"
            />
          </div>
          <div>
            <Label className="text-xs" htmlFor={fid("supplier")}>Supplier (optional)</Label>
            <select
              id={fid("supplier")}
              name="supplierId"
              defaultValue={entry?.supplierId ?? ""}
              className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Not picked, use the product cost</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}, {s.defaultCostCents != null ? `$${centsToInput(s.defaultCostCents)} each` : "no cost set"}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">Only used to estimate the cost until stock is assigned.</p>
          </div>
        </>
      )}
      <div>
        <Label className="text-xs" htmlFor={fid("profit")}>Profit ($, optional)</Label>
        <Input
          id={fid("profit")}
          name="profit"
          type="number"
          step="0.01"
          placeholder={older ? "0.00" : "Estimated for you"}
          defaultValue={
            entry?.profitCents != null ? centsToInput(entry.profitCents) : undefined
          }
          className="mt-1"
        />
        <p className="mt-1 text-xs text-muted-foreground">
          {older
            ? "Leave blank to only count the amount as revenue."
            : "Leave blank to estimate it from the account cost. If you enter it, use the profit before replacements. The actual cost takes over once stock is assigned."}
        </p>
      </div>
      <div>
        <Label className="text-xs" htmlFor={fid("notes")}>Notes (optional)</Label>
        <Input
          id={fid("notes")}
          name="notes"
          placeholder="e.g. paid by Zelle"
          defaultValue={entry?.notes ?? undefined}
          className="mt-1"
        />
      </div>
      <div className={entry ? "sm:col-span-2" : "sm:col-span-2 lg:col-span-3"}>
        <SourceFields key={round} source={entry ? entry.source : undefined} tags={tags} />
      </div>
      <div className={entry ? "sm:col-span-2" : "sm:col-span-2 lg:col-span-3"}>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving..." : entry ? "Save changes" : "Add order"}
        </Button>
      </div>
    </form>
  );
}
