"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { portalUpdateUnit } from "@/actions/portal";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type UnitRow = {
  id: string;
  orderRef: string;
  product: string;
  position: number;
  status: string;
  statusLabel: string;
  receivedAt: string | null;
  distributedAt: string | null;
  warrantyEndsAt: string | null;
  perUnitWarranty: boolean;
  replacementFor: number | null;
  replacedBy: number | null;
  studentRef: string | null;
  notes: string | null;
  /** The latest send to a student's ticket. Null for every unit that was never sent that way. */
  delivery: { state: string; student: string; claimed: boolean } | null;
};

export type OrderRow = {
  id: string;
  ref: string;
  product: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  status: string;
  statusLabel: string;
  createdAt: string;
  paidAt: string | null;
  payPath: string | null;
  received: number;
  waiting: number;
};

const d = (iso: string | null) => (iso ? formatDate(new Date(iso)) : "");
const day = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso)) : "";

function warrantyText(u: UnitRow, now: number): string {
  if (!u.perUnitWarranty) return "Order warranty";
  if (!u.warrantyEndsAt) return "Starts at handover";
  const end = new Date(u.warrantyEndsAt).getTime();
  return end >= now ? `Until ${d(u.warrantyEndsAt)}` : `Ended ${d(u.warrantyEndsAt)}`;
}

function csv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    let s = String(v ?? "");
    // Spreadsheet formula injection guard.
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\n");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_TONE: Record<string, string> = {
  sourcing: "border-brand-warning/50 text-brand-warning",
  ready: "border-brand-gold/50 text-brand-gold",
  received: "border-brand-success/50 text-brand-success",
  distributed: "border-border text-foreground",
  replaced: "border-border text-muted-foreground",
};

/** The student as the table shows them: typed in by the team, or else the one the unit was sent to. */
const studentOf = (u: UnitRow) => u.studentRef ?? (u.delivery && (u.delivery.claimed || u.delivery.state === "notified") ? u.delivery.student : null);
/** Told, not opened yet: said beside the status, because it is not distributed. */
const waitingOnStudent = (u: UnitRow) => u.status === "received" && u.delivery?.state === "notified";

/**
 * `previewBase` is set only on the owner's preview: nothing can be edited and details link to the preview page.
 * `distribute` is on only while ticket delivery is.
 */
export function UnitsTable({ units, previewBase, distribute = false }: { units: UnitRow[]; previewBase?: string; distribute?: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [editing, setEditing] = useState<UnitRow | null>(null);
  const [now] = useState(() => Date.now());

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return units.filter((u) => {
      if (status !== "all" && u.status !== status) return false;
      if (!t) return true;
      return [u.orderRef, u.product, studentOf(u) ?? "", u.notes ?? "", `unit ${u.position}`].some((v) => v.toLowerCase().includes(t));
    });
  }, [units, q, status]);

  const exportCsv = () =>
    download(
      "units.csv",
      csv([
        ["Order", "Unit", "Product", "Status", "Received", "Distributed", "Warranty", "Student reference", "Notes"],
        ...shown.map((u) => [
          u.orderRef,
          u.replacementFor ? `${u.position} (replacement)` : u.position,
          u.product,
          waitingOnStudent(u) ? `${u.statusLabel}, student notified` : u.statusLabel,
          d(u.receivedAt),
          d(u.distributedAt),
          warrantyText(u, now),
          studentOf(u) ?? "",
          u.notes ?? "",
        ]),
      ]),
    );

  const actions = (u: UnitRow) => (
    <>
      {distribute && !previewBase && (u.delivery || (u.status === "received" && !u.distributedAt)) && (
        <Button asChild variant={u.delivery ? "ghost" : "outline"} size="sm" className="max-sm:h-11 max-sm:flex-1 max-sm:border max-sm:border-border/60">
          <Link href={`/partner-portal/units/${u.id}/distribute`} prefetch={false}>
            {u.delivery ? "Delivery" : "Distribute"}
          </Link>
        </Button>
      )}
      {(u.status === "received" || u.status === "distributed") && !u.delivery?.claimed && (
        <Button asChild variant="ghost" size="sm" className="max-sm:h-11 max-sm:flex-1 max-sm:border max-sm:border-border/60">
          <Link href={`${previewBase ?? "/partner-portal"}/units/${u.id}`} prefetch={false}>
            Details
          </Link>
        </Button>
      )}
      {u.status !== "replaced" && !previewBase && (
        <Button variant="ghost" size="sm" className="max-sm:h-11 max-sm:flex-1 max-sm:border max-sm:border-border/60" onClick={() => setEditing(u)}>
          Edit
        </Button>
      )}
    </>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search order, student reference or notes"
          aria-label="Search units"
          className="h-9 max-w-xs"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Filter by status"
          className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
        >
          <option value="all">All statuses</option>
          <option value="sourcing">Being sourced</option>
          <option value="ready">Ready, awaiting handover</option>
          <option value="received">Received</option>
          <option value="distributed">Distributed</option>
          <option value="replaced">Replaced</option>
        </select>
        <span className="text-xs text-muted-foreground">
          {shown.length} of {units.length}
        </span>
        <Button variant="outline" size="sm" className="ml-auto" onClick={exportCsv} disabled={shown.length === 0}>
          Export CSV
        </Button>
      </div>

      {units.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground">
          Units from your paid orders will show here.
        </p>
      ) : (
        <>
        {/* On a phone the last columns, with the buttons, would be out of sight. */}
        <ul className="space-y-3 sm:hidden">
          {shown.map((u) => (
            <li key={u.id} className="rounded-lg border border-border/60 bg-card p-4 text-center">
              <p className="font-medium">
                Unit {u.position}
                {u.replacementFor !== null && ", replacement"}
              </p>
              <p className="mt-0.5 font-mono text-xs text-muted-foreground">{u.orderRef}</p>
              <Badge variant="outline" className={`mt-2 ${STATUS_TONE[u.status] ?? ""}`}>
                {u.statusLabel}
              </Badge>
              {waitingOnStudent(u) && <p className="mt-1 text-xs text-brand-gold">Student notified</p>}
              <p className="mt-2 text-xs text-muted-foreground">
                {u.receivedAt ? `Received ${d(u.receivedAt)}` : "Not received yet"}
                {u.distributedAt && `, distributed ${d(u.distributedAt)}`}
              </p>
              <p className="text-xs text-muted-foreground">Warranty: {warrantyText(u, now)}</p>
              {studentOf(u) && <p className="mt-1 text-sm [overflow-wrap:anywhere]">{studentOf(u)}</p>}
              {u.notes && <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{u.notes}</p>}
              <div className="mt-3 flex flex-wrap justify-center gap-2 empty:hidden">{actions(u)}</div>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto rounded-lg border border-border/60 sm:block">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="sticky top-0 bg-brand-raised/80 text-left text-xs uppercase tracking-wide text-muted-foreground backdrop-blur">
              <tr>
                <th className="px-3 py-2 font-medium">Order</th>
                <th className="px-3 py-2 font-medium">Unit</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Received</th>
                <th className="px-3 py-2 font-medium">Distributed</th>
                <th className="px-3 py-2 font-medium">Warranty</th>
                <th className="px-3 py-2 font-medium">Student reference</th>
                <th className="px-3 py-2 font-medium">Notes</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {shown.map((u) => (
                <tr key={u.id} className="hover:bg-brand-raised/40">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{u.orderRef}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {u.position}
                    {u.replacementFor !== null && <span className="ml-1 text-xs text-muted-foreground">replacement</span>}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className={STATUS_TONE[u.status] ?? ""}>
                      {u.statusLabel}
                    </Badge>
                    {waitingOnStudent(u) && <span className="mt-1 block whitespace-nowrap text-xs text-brand-gold">Student notified</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{d(u.receivedAt) || <span className="text-muted-foreground">Not yet</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2">{d(u.distributedAt) || <span className="text-muted-foreground">Not yet</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs">{warrantyText(u, now)}</td>
                  <td className="max-w-[12rem] truncate px-3 py-2" title={studentOf(u) ?? ""}>
                    {studentOf(u)}
                  </td>
                  <td className="max-w-[16rem] truncate px-3 py-2 text-muted-foreground" title={u.notes ?? ""}>
                    {u.notes}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {actions(u)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {editing && <EditUnit unit={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditUnit({ unit, onClose }: { unit: UnitRow; onClose: () => void }) {
  const [studentRef, setStudentRef] = useState(unit.studentRef ?? "");
  const [notes, setNotes] = useState(unit.notes ?? "");
  const [distributedOn, setDistributedOn] = useState(day(unit.distributedAt));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const save = () =>
    start(async () => {
      setError(null);
      const r = await portalUpdateUnit({
        slotId: unit.id,
        studentRef,
        notes,
        distributedOn: unit.receivedAt ? distributedOn : undefined,
      });
      if (r.ok) onClose();
      else setError(r.error);
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {unit.orderRef}, unit {unit.position}
          </DialogTitle>
          <DialogDescription>Only your team sees and edits these details.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Student reference</span>
            <Input value={studentRef} maxLength={80} onChange={(e) => setStudentRef(e.target.value)} placeholder="Name, ID or anything you use" />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Distributed on</span>
            {unit.receivedAt ? (
              <Input type="date" value={distributedOn} min={day(unit.receivedAt)} onChange={(e) => setDistributedOn(e.target.value)} />
            ) : (
              <span className="block text-xs text-muted-foreground">You can set this once ACCSHOPP has handed the unit over to you.</span>
            )}
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Notes</span>
            <textarea
              value={notes}
              maxLength={500}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            />
          </label>
          <p className="text-xs text-muted-foreground">Never put passwords or login details here. They are on the unit&apos;s Details page.</p>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {pending ? "Saving" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrdersTable({ orders, preview = false }: { orders: OrderRow[]; preview?: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return orders.filter((o) => (status === "all" || o.status === status) && (!t || `${o.ref} ${o.product}`.toLowerCase().includes(t)));
  }, [orders, q, status]);

  const exportCsv = () =>
    download(
      "orders.csv",
      csv([
        ["Order", "Date", "Product", "Units", "Unit price", "Total", "Status", "Paid on", "Received", "Waiting"],
        ...shown.map((o) => [
          o.ref,
          d(o.createdAt),
          o.product,
          o.quantity,
          formatMoney(o.unitPriceCents),
          formatMoney(o.totalCents),
          o.statusLabel,
          d(o.paidAt),
          o.received,
          o.waiting,
        ]),
      ]),
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search orders" aria-label="Search orders" className="h-9 max-w-xs" />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Filter by payment status"
          className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
        >
          <option value="all">All orders</option>
          <option value="paid">Paid</option>
          <option value="unpaid">Awaiting payment</option>
          <option value="payment_review">Payment being checked</option>
          <option value="expired">Expired</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <Button variant="outline" size="sm" className="ml-auto" onClick={exportCsv} disabled={shown.length === 0}>
          Export CSV
        </Button>
      </div>
      {orders.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground">No orders yet.</p>
      ) : (
        <>
        <ul className="space-y-3 sm:hidden">
          {shown.map((o) => (
            <li key={o.id} className="rounded-lg border border-border/60 bg-card p-4 text-center">
              <p className="font-mono text-xs text-muted-foreground">{o.ref}</p>
              <p className="mt-1 font-display text-xl tabular-nums">{formatMoney(o.totalCents)}</p>
              <p className="text-sm">
                {o.quantity} x {formatMoney(o.unitPriceCents)}
              </p>
              <p className="mt-2 text-sm font-medium">{o.statusLabel}</p>
              <p className="text-xs text-muted-foreground">
                {o.paidAt ? `Paid ${d(o.paidAt)}, ${o.received} received, ${o.waiting} waiting` : `Ordered ${d(o.createdAt)}`}
              </p>
              {o.payPath && !preview && (
                <Button asChild className="mt-3 h-11 w-full">
                  <a href={o.payPath}>Pay</a>
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto rounded-lg border border-border/60 sm:block">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-brand-raised/80 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Order</th>
                <th className="px-3 py-2 font-medium">Date</th>
                <th className="px-3 py-2 font-medium">Units</th>
                <th className="px-3 py-2 text-right font-medium">Total</th>
                <th className="px-3 py-2 font-medium">Payment</th>
                <th className="px-3 py-2 font-medium">Received</th>
                <th className="px-3 py-2 font-medium">Waiting</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {shown.map((o) => (
                <tr key={o.id} className="hover:bg-brand-raised/40">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{o.ref}</td>
                  <td className="whitespace-nowrap px-3 py-2">{d(o.createdAt)}</td>
                  <td className="px-3 py-2">
                    {o.quantity} x {formatMoney(o.unitPriceCents)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(o.totalCents)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {o.statusLabel}
                    {o.paidAt && <span className="block text-xs text-muted-foreground">{d(o.paidAt)}</span>}
                  </td>
                  <td className="px-3 py-2">{o.status === "paid" ? o.received : ""}</td>
                  <td className="px-3 py-2">{o.status === "paid" ? o.waiting : ""}</td>
                  <td className="px-3 py-2 text-right">
                    {o.payPath && !preview && (
                      <Button asChild size="sm">
                        <a href={o.payPath}>Pay</a>
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
