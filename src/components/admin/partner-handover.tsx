"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { recordHandoverAction } from "@/actions/admin/portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Unit = { slotId: string; orderCode: string; position: number; hasStock: boolean; productId: string };
type Stock = { id: string; productId: string; hint: string | null; supplierName: string };

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The owner's one action per unit: verified stock (if not assigned yet) plus the handover day. */
export function PartnerHandover({ partnerId, units, stock }: { partnerId: string; units: Unit[]; stock: Stock[] }) {
  if (units.length === 0) return <p className="text-sm text-muted-foreground">Nothing is waiting for handover.</p>;
  return (
    <ul className="divide-y divide-border/60">
      {units.map((u) => (
        <HandoverRow key={u.slotId} partnerId={partnerId} unit={u} stock={stock.filter((s) => s.productId === u.productId)} />
      ))}
    </ul>
  );
}

function HandoverRow({ partnerId, unit, stock }: { partnerId: string; unit: Unit; stock: Stock[] }) {
  const [stockId, setStockId] = useState("");
  const [day, setDay] = useState(today);
  const [key] = useState(newKey);
  const [pending, start] = useTransition();
  const needsStock = !unit.hasStock;

  return (
    <li className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
      <span className="min-w-[9rem] font-mono text-xs">
        {unit.orderCode} #{unit.position}
      </span>
      {needsStock ? (
        stock.length === 0 ? (
          <span className="text-xs text-muted-foreground">No verified stock for this product yet</span>
        ) : (
          <select value={stockId} onChange={(e) => setStockId(e.target.value)} className="h-8 rounded-md border border-input bg-transparent px-2 text-xs" aria-label="Verified stock account">
            <option value="">Pick verified stock</option>
            {stock.map((s) => (
              <option key={s.id} value={s.id}>
                {s.supplierName} ...{s.hint ?? ""}
              </option>
            ))}
          </select>
        )
      ) : (
        <span className="text-xs text-muted-foreground">Stock assigned</span>
      )}
      <Input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} className="h-8 w-[9.5rem] text-xs" aria-label="Handover date" />
      <Button
        size="sm"
        className="ml-auto"
        disabled={pending || (needsStock && !stockId)}
        onClick={() =>
          start(async () => {
            const r = await recordHandoverAction({ partnerId, slotId: unit.slotId, stockAccountId: stockId || undefined, day, requestKey: key });
            if (r.ok) toast.success("Handover recorded. The unit's warranty starts on that day.");
            else toast.error(r.error);
          })
        }
      >
        Record handover
      </Button>
    </li>
  );
}
