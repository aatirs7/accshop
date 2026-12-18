"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  cancelPurchaseOrderAction,
  createPurchaseOrderAction,
  editPurchaseOrderAction,
  markOrderedAction,
  recordPaymentAction,
  recordReceiptAction,
  recordUnitOutcomeAction,
  reversePaymentAction,
  setLowStockThresholdAction,
  type PurchasingResult,
} from "@/actions/admin/purchasing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

// Records only: none of these forms pay anyone or message a supplier.

const selectClass = "mt-1 block h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm sm:h-9";

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function useRun() {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<PurchasingResult>, ok: string, after?: (r: PurchasingResult) => void) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        router.refresh();
      } else {
        toast.error(r.error);
      }
      after?.(r);
    });
  return { pending, run };
}

type Option = { id: string; label: string };

export function NewPurchaseOrderForm({ suppliers, today }: { suppliers: Option[]; today: string }) {
  const { pending, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  const key = useRef(newKey());
  return (
    <form
      ref={formRef}
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("requestKey", key.current);
        run(() => createPurchaseOrderAction(fd), "Purchase order saved as draft", (r) => {
          if (r.ok) {
            key.current = newKey();
            formRef.current?.reset();
          }
        });
      }}
    >
      <div className="sm:col-span-2">
        <Label className="text-xs">Supplier</Label>
        <select name="supplierId" required className={selectClass} defaultValue="">
          <option value="" disabled className="bg-card">Pick a supplier</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id} className="bg-card">{s.label}</option>
          ))}
        </select>
      </div>
      <div>
        <Label className="text-xs">Units</Label>
        <Input name="units" type="number" min={1} max={10000} required inputMode="numeric" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Agreed price per unit (USD)</Label>
        <Input name="unitPrice" required inputMode="decimal" placeholder="210" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Payment terms</Label>
        <select name="paymentTerms" className={selectClass} defaultValue="prepay">
          <option value="prepay" className="bg-card">Prepay (advance)</option>
          <option value="after_receipt" className="bg-card">Pay after receipt</option>
        </select>
      </div>
      <div>
        <Label className="text-xs">Expected delivery (optional)</Label>
        <Input name="expectedOn" type="date" min={today} className="mt-1 h-11 sm:h-9 [color-scheme:dark]" />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs">Notes (internal)</Label>
        <Textarea name="notes" rows={2} maxLength={2000} className="mt-1" />
      </div>
      <label className="flex items-center justify-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="isTest" value="1" className="size-4" />
        Practice entry (left out of every money figure)
      </label>
      <Button type="submit" disabled={pending} className="h-11 sm:col-span-2 sm:h-9">
        {pending ? "Saving…" : "Save purchase order"}
      </Button>
    </form>
  );
}

export function EditPurchaseOrderForm(props: {
  poId: string;
  draft: boolean;
  units: number;
  unitPrice: string;
  paymentTerms: string;
  expectedOn: string | null;
  notes: string | null;
}) {
  const { pending, run } = useRun();
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!props.draft) {
          fd.set("units", String(props.units));
          fd.set("unitPrice", props.unitPrice);
        }
        run(() => editPurchaseOrderAction(props.poId, fd), "Saved");
      }}
    >
      <div>
        <Label className="text-xs">Units{props.draft ? "" : " (fixed once ordered)"}</Label>
        <Input name="units" type="number" min={1} max={10000} defaultValue={props.units} disabled={!props.draft} className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Price per unit (USD){props.draft ? "" : " (fixed once ordered)"}</Label>
        <Input name="unitPrice" defaultValue={props.unitPrice} disabled={!props.draft} inputMode="decimal" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Payment terms</Label>
        <select name="paymentTerms" className={selectClass} defaultValue={props.paymentTerms}>
          <option value="prepay" className="bg-card">Prepay (advance)</option>
          <option value="after_receipt" className="bg-card">Pay after receipt</option>
        </select>
      </div>
      <div>
        <Label className="text-xs">Expected delivery</Label>
        <Input name="expectedOn" type="date" defaultValue={props.expectedOn ?? ""} className="mt-1 h-11 sm:h-9 [color-scheme:dark]" />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs">Notes (internal)</Label>
        <Textarea name="notes" rows={2} maxLength={2000} defaultValue={props.notes ?? ""} className="mt-1" />
      </div>
      <Button type="submit" variant="outline" disabled={pending} className="h-11 sm:col-span-2 sm:h-9">
        {pending ? "Saving…" : "Save changes"}
      </Button>
    </form>
  );
}

export function MarkOrderedButton({ poId }: { poId: string }) {
  const { pending, run } = useRun();
  return (
    <Button
      disabled={pending}
      onClick={() => {
        if (!window.confirm("Mark this purchase order as ordered? Units and price are fixed after this. Nothing is sent to the supplier.")) return;
        run(() => markOrderedAction(poId), "Marked ordered");
      }}
    >
      {pending ? "Saving…" : "Mark ordered"}
    </Button>
  );
}

export function CancelPurchaseOrderForm({ poId, owed }: { poId: string; owed: number }) {
  const { pending, run } = useRun();
  const [reason, setReason] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!window.confirm(`Cancel the ${owed} ${owed === 1 ? "unit" : "units"} still owed? Received units stay on record. Then record a refund, or keep the balance as supplier credit.`)) return;
        run(() => cancelPurchaseOrderAction(poId, reason), "Purchase order cancelled");
      }}
    >
      <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} placeholder="Why it's being cancelled (internal)" />
      <Button type="submit" variant="destructive" disabled={pending || reason.trim().length < 3} className="h-11 w-full sm:h-9">
        {pending ? "Cancelling…" : "Cancel remaining units"}
      </Button>
    </form>
  );
}

export function ReceiptForm(props: {
  poId: string;
  owed: number;
  today: string;
  batches: { batchId: string; label: string; ids: string[] }[];
}) {
  const { pending, run } = useRun();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [day, setDay] = useState(props.today);
  const [note, setNote] = useState("");
  const key = useRef(newKey());
  if (props.batches.length === 0) {
    return <p className="text-center text-sm text-muted-foreground">No new submissions from this supplier yet. Accounts they add on their link show up here.</p>;
  }
  const ids = props.batches.filter((b) => picked.has(b.batchId)).flatMap((b) => b.ids);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => recordReceiptAction(props.poId, ids, day, note, key.current), "Delivery recorded", (r) => {
          if (r.ok) {
            key.current = newKey();
            setPicked(new Set());
            setNote("");
          }
        });
      }}
    >
      <ul className="space-y-2">
        {props.batches.map((b) => (
          <li key={b.batchId}>
            <label className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-3 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={picked.has(b.batchId)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(b.batchId);
                  else next.delete(b.batchId);
                  setPicked(next);
                }}
              />
              <span className="min-w-0 flex-1">{b.label}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label className="text-xs">Arrived on</Label>
          <Input type="date" value={day} max={props.today} onChange={(e) => setDay(e.target.value)} className="mt-1 h-11 sm:h-9 [color-scheme:dark]" />
        </div>
        <div>
          <Label className="text-xs">Note (optional)</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="mt-1 h-11 sm:h-9" />
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground">
        {ids.length} picked, {props.owed} still owed. Linking doesn&apos;t approve anything: review each account on Inventory as usual.
      </p>
      <Button type="submit" disabled={pending || ids.length === 0 || ids.length > props.owed} className="h-11 w-full sm:h-9">
        {pending ? "Saving…" : "Record delivery"}
      </Button>
    </form>
  );
}

export function OutcomeForm({ poId, stockAccountId, options }: { poId: string; stockAccountId: string; options: Option[] }) {
  const { pending, run } = useRun();
  const [outcome, setOutcome] = useState(options[0]?.id ?? "");
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className="h-9 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm">
        {options.map((o) => (
          <option key={o.id} value={o.id} className="bg-card">{o.label}</option>
        ))}
      </select>
      <Button
        size="sm"
        variant="outline"
        disabled={pending || !outcome}
        onClick={() => {
          if (!window.confirm("Save this outcome? It can't be changed afterwards.")) return;
          run(() => recordUnitOutcomeAction(poId, stockAccountId, outcome, ""), "Outcome saved");
        }}
      >
        Save outcome
      </Button>
    </div>
  );
}

export function PaymentForm(props: {
  suppliers: Option[];
  orders: (Option & { supplierId: string })[];
  kinds: Option[];
  today: string;
  fixedSupplierId?: string;
  fixedOrderId?: string;
}) {
  const { pending, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  const key = useRef(newKey());
  const [supplierId, setSupplierId] = useState(props.fixedSupplierId ?? "");
  const [askSeparate, setAskSeparate] = useState(false);
  const orders = props.orders.filter((o) => o.supplierId === supplierId);
  return (
    <form
      ref={formRef}
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("requestKey", key.current);
        if (props.fixedSupplierId) fd.set("supplierId", props.fixedSupplierId);
        if (props.fixedOrderId) fd.set("purchaseOrderId", props.fixedOrderId);
        run(() => recordPaymentAction(fd), "Entry recorded", (r) => {
          if (r.ok) {
            key.current = newKey();
            formRef.current?.reset();
            setAskSeparate(false);
          } else if (r.duplicate) {
            setAskSeparate(true);
          }
        });
      }}
    >
      {!props.fixedSupplierId && (
        <div>
          <Label className="text-xs">Supplier</Label>
          <select name="supplierId" required className={selectClass} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="" disabled className="bg-card">Pick a supplier</option>
            {props.suppliers.map((s) => (
              <option key={s.id} value={s.id} className="bg-card">{s.label}</option>
            ))}
          </select>
        </div>
      )}
      {!props.fixedOrderId && (
        <div>
          <Label className="text-xs">Purchase order (optional)</Label>
          <select name="purchaseOrderId" className={selectClass} defaultValue="">
            <option value="" className="bg-card">Not tied to one order</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id} className="bg-card">{o.label}</option>
            ))}
          </select>
        </div>
      )}
      <div>
        <Label className="text-xs">Kind</Label>
        <select name="kind" required className={selectClass} defaultValue="payment">
          {props.kinds.map((k) => (
            <option key={k.id} value={k.id} className="bg-card">{k.label}</option>
          ))}
        </select>
      </div>
      <div>
        <Label className="text-xs">Amount (USD)</Label>
        <Input name="amount" required inputMode="decimal" placeholder="1050" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Date</Label>
        <Input name="paidOn" type="date" required defaultValue={props.today} max={props.today} className="mt-1 h-11 sm:h-9 [color-scheme:dark]" />
      </div>
      <div>
        <Label className="text-xs">Method (optional)</Label>
        <Input name="method" maxLength={60} placeholder="Zelle, crypto, cash…" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Reference (optional)</Label>
        <Input name="reference" maxLength={120} placeholder="Transaction id" className="mt-1 h-11 sm:h-9" />
      </div>
      <div>
        <Label className="text-xs">Note (optional)</Label>
        <Input name="note" maxLength={1000} className="mt-1 h-11 sm:h-9" />
      </div>
      {askSeparate && (
        <label className="flex items-center justify-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" name="separate" value="1" className="size-4" />
          This is a separate payment, not the one already recorded
        </label>
      )}
      <p className="text-center text-xs text-muted-foreground sm:col-span-2">
        Records money that already moved. Nothing is paid or sent from here. Entries can&apos;t be edited or deleted; fix a mistake with Reverse.
      </p>
      <Button type="submit" disabled={pending} className="h-11 sm:col-span-2 sm:h-9">
        {pending ? "Saving…" : "Record entry"}
      </Button>
    </form>
  );
}

export function ReversePaymentButton({ paymentId }: { paymentId: string }) {
  const { pending, run } = useRun();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        const reason = window.prompt("Why is this entry wrong? A reversal entry is added; the original stays on record.");
        if (!reason) return;
        run(() => reversePaymentAction(paymentId, reason), "Reversal recorded");
      }}
    >
      Reverse
    </Button>
  );
}

export function ThresholdForm({ productId, name, initial }: { productId: string; name: string; initial: number }) {
  const { pending, run } = useRun();
  const [value, setValue] = useState(String(initial));
  return (
    <form
      className="flex flex-wrap items-end justify-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setLowStockThresholdAction(productId, value), "Alert level saved");
      }}
    >
      <div>
        <Label className="text-xs">Alert when {name} ready is below</Label>
        <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" className="mt-1 h-11 w-28 text-center sm:h-9" />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={pending} className="h-11 sm:h-9">
        Save
      </Button>
    </form>
  );
}
