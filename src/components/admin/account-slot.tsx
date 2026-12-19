"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  assignStockAction,
  markAccountDeliveredAction,
  replaceAccountAction,
  replaceFromOverview,
  setSlotRecipientAction,
  setStockUnitCostAction,
  setUpSlotsAction,
  unassignStockAction,
} from "@/actions/admin/slots";
import type { ActionResult } from "@/actions/admin/orders";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PrepaidDeliveryForm } from "@/components/admin/wholesale";

export type StockOption = { id: string; label: string };

const selectClass =
  "mt-1 block h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm sm:w-auto";

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Runs an action, toasts, refreshes. */
function useRun() {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<ActionResult>, ok: string, after?: () => void) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        after?.();
        router.refresh();
      } else {
        toast.error(r.error);
      }
    });
  return { pending, run };
}

/**
 * Pick an approved stock account and assign or replace in one click. The
 * request key stays the same until it succeeds, so a double tap or a retry
 * can't assign twice.
 */
function StockPicker(props: {
  options: StockOption[];
  label: string;
  button: string;
  confirmText?: string;
  onSubmit: (stockId: string, key: string) => Promise<ActionResult>;
  successText: string;
}) {
  const { pending, run } = useRun();
  const [stockId, setStockId] = useState(props.options[0]?.id ?? "");
  const key = useRef(newKey());
  if (props.options.length === 0) {
    return <p className="text-xs text-muted-foreground">No approved stock available. Approve accounts on Inventory first.</p>;
  }
  return (
    <div className="flex flex-wrap items-end justify-center gap-2">
      <div className="w-full sm:w-auto">
        <Label className="text-xs">{props.label}</Label>
        <select className={selectClass} value={stockId} onChange={(e) => setStockId(e.target.value)}>
          {props.options.map((o) => (
            <option key={o.id} value={o.id} className="bg-card">
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <Button
        size="sm"
        disabled={pending || !stockId}
        onClick={() => {
          if (props.confirmText && !window.confirm(props.confirmText)) return;
          run(() => props.onSubmit(stockId, key.current), props.successText, () => {
            key.current = newKey();
          });
        }}
      >
        {pending ? "Working…" : props.button}
      </Button>
    </div>
  );
}

function DeliveredForm(props: { ref_: string; defaultDay: string; minDay?: string; maxDay: string; label: string }) {
  const { pending, run } = useRun();
  const [day, setDay] = useState(props.defaultDay);
  return (
    <form
      className="flex flex-wrap items-center justify-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => markAccountDeliveredAction(props.ref_, day), "Delivery date saved");
      }}
    >
      <input
        type="date"
        value={day}
        min={props.minDay}
        max={props.maxDay}
        required
        onChange={(e) => setDay(e.target.value)}
        aria-label="Delivered to recipient on"
        className="h-8 rounded-md border border-input bg-transparent px-2 text-sm [color-scheme:dark]"
      />
      <Button type="submit" size="sm" variant="outline" disabled={pending || !day}>
        {pending ? "Saving…" : props.label}
      </Button>
    </form>
  );
}

/**
 * Inventory controls for one account on any order: assign approved stock,
 * unassign before delivery, record the day it reached its recipient, and
 * replace it once. Nothing here emails anyone.
 */
export function SlotControls(props: {
  slotRef: string;
  assigned: { label: string; href?: string } | null;
  deliveredDay: string | null;
  deliveredLabel: string | null;
  minDay?: string;
  maxDay: string;
  warrantyText: string | null;
  canAssign: boolean;
  canReplace: boolean;
  replaceBlockedText?: string | null;
  isReplacement: boolean;
  options: StockOption[];
  /**
   * Set on a payment link order that isn't paid: accounts can't be marked
   * delivered, and `exceptionSlotId` offers the audited exception instead.
   */
  deliveryLocked?: { text: string; exceptionSlotId: string | null };
}) {
  const { pending, run } = useRun();
  return (
    <div className="space-y-3 rounded-md border border-border/60 p-3 text-center">
      <p className="text-xs uppercase tracking-wider text-muted-foreground">
        From inventory{props.isReplacement ? " (replacement)" : ""}
      </p>
      {props.assigned ? (
        <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
          {props.assigned.href ? (
            <Link href={props.assigned.href} className="underline" title="Open to reveal or copy the login (audited)">
              {props.assigned.label}
            </Link>
          ) : (
            <span>{props.assigned.label}</span>
          )}
          {!props.deliveredDay && (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                if (!window.confirm("Take this stock account off and put it back in available stock?")) return;
                run(() => unassignStockAction(props.slotRef), "Unassigned, back in stock");
              }}
            >
              Unassign
            </Button>
          )}
        </div>
      ) : props.canAssign ? (
        <StockPicker
          options={props.options}
          label="Approved stock"
          button="Assign"
          successText="Assigned. Nothing was sent to anyone."
          onSubmit={(stockId, key) => assignStockAction(props.slotRef, stockId, key)}
        />
      ) : (
        <p className="text-xs text-muted-foreground">No stock account assigned.</p>
      )}

      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {props.deliveredLabel ? `Delivered to recipient on ${props.deliveredLabel}.` : "Not delivered yet."}
          {props.warrantyText ? ` ${props.warrantyText}` : ""}
        </p>
        {props.deliveryLocked ? (
          <>
            <p className="text-xs text-muted-foreground">{props.deliveryLocked.text}</p>
            {props.deliveryLocked.exceptionSlotId && !props.deliveredDay && (
              <PrepaidDeliveryForm slotId={props.deliveryLocked.exceptionSlotId} maxDay={props.maxDay} />
            )}
          </>
        ) : (
          <DeliveredForm
            ref_={props.slotRef}
            defaultDay={props.deliveredDay ?? props.maxDay}
            minDay={props.minDay}
            maxDay={props.maxDay}
            label={props.deliveredDay ? "Change delivery date" : "Mark this account delivered"}
          />
        )}
      </div>

      {props.canReplace ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Replace this account</summary>
          <div className="mt-2">
            <StockPicker
              options={props.options}
              label="Replacement stock"
              button="Replace"
              confirmText="Replace this account? One replacement per account. Its warranty keeps the original end date, and the replacement's actual cost is charged once."
              successText="Replacement recorded. Nothing was sent to anyone."
              onSubmit={(stockId, key) => replaceAccountAction(props.slotRef, stockId, key)}
            />
          </div>
        </details>
      ) : props.replaceBlockedText ? (
        <p className="text-xs text-muted-foreground">{props.replaceBlockedText}</p>
      ) : null}
    </div>
  );
}

export function RecipientForm(props: { slotId: string; initial: string }) {
  const { pending, run } = useRun();
  const [value, setValue] = useState(props.initial);
  return (
    <form
      className="flex flex-wrap items-end justify-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setSlotRecipientAction(props.slotId, value), "Recipient saved");
      }}
    >
      <div className="w-full sm:w-64">
        <Label className="text-xs">Recipient (student)</Label>
        <Input className="mt-1 h-9" value={value} maxLength={200} placeholder="Name or Discord handle" onChange={(e) => setValue(e.target.value)} />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={pending || value === props.initial}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

export function SetUpSlotsForm(props: { kind: "manual" | "bulk"; parentId: string; defaultCount: number; existing: number }) {
  const { pending, run } = useRun();
  const [count, setCount] = useState(String(Math.max(props.defaultCount, props.existing, 1)));
  return (
    <form
      className="flex flex-wrap items-end justify-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setUpSlotsAction(props.kind, props.parentId, Number(count)), "Account slots ready");
      }}
    >
      <div>
        <Label className="text-xs">Accounts on this order</Label>
        <Input className="mt-1 h-9 w-24" type="number" min={1} max={500} step={1} value={count} onChange={(e) => setCount(e.target.value)} />
      </div>
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Working…" : props.existing ? "Add slots" : "Set up account slots"}
      </Button>
    </form>
  );
}

export function UnitCostForm(props: { stockId: string; initialDollars: string }) {
  const { pending, run } = useRun();
  const [value, setValue] = useState(props.initialDollars);
  return (
    <form
      className="flex flex-wrap items-end justify-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setStockUnitCostAction(props.stockId, value), "Unit cost saved");
      }}
    >
      <div>
        <Label className="text-xs">Unit cost ($)</Label>
        <Input className="mt-1 h-9 w-28" inputMode="decimal" value={value} placeholder="210" onChange={(e) => setValue(e.target.value)} />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={pending || !value}>
        {pending ? "Saving…" : "Save cost"}
      </Button>
    </form>
  );
}

/**
 * Overview: record a replacement against a delivered account, using an
 * approved stock account. Same rule as Replace on the order: one per
 * account, actual cost, charged once.
 */
export function OverviewReplacementForm(props: { accounts: StockOption[]; options: StockOption[] }) {
  const { pending, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  const key = useRef(newKey());
  if (props.accounts.length === 0) {
    return (
      <p className="text-center text-sm text-muted-foreground">
        No delivered accounts from the last 60 days can take a replacement. Mark accounts delivered on their order first.
      </p>
    );
  }
  return (
    <form
      ref={formRef}
      className="grid gap-4 sm:grid-cols-2"
      action={(fd) => {
        fd.set("requestKey", key.current);
        run(() => replaceFromOverview(fd), "Replacement recorded", () => {
          key.current = newKey();
          formRef.current?.reset();
        });
      }}
    >
      <div>
        <Label className="text-xs" htmlFor="repl-original">Account being replaced</Label>
        <select id="repl-original" name="original" required className={selectClass + " sm:w-full"}>
          {props.accounts.map((a) => (
            <option key={a.id} value={a.id} className="bg-card">
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label className="text-xs" htmlFor="repl-stock">Replacement stock account</Label>
        {props.options.length ? (
          <select id="repl-stock" name="stockAccountId" required className={selectClass + " sm:w-full"}>
            {props.options.map((o) => (
              <option key={o.id} value={o.id} className="bg-card">
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">No approved stock available.</p>
        )}
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs" htmlFor="repl-notes">Notes (optional)</Label>
        <Input id="repl-notes" name="notes" maxLength={500} placeholder="e.g. banned on day 3" className="mt-1" />
      </div>
      <div className="flex flex-wrap items-center justify-center gap-4 sm:col-span-2">
        <Button type="submit" size="sm" disabled={pending || !props.options.length}>
          {pending ? "Saving…" : "Record replacement"}
        </Button>
        <p className="text-xs text-muted-foreground">
          Charged at the stock account&apos;s actual cost, once. Nothing is sent to anyone.
        </p>
      </div>
    </form>
  );
}
