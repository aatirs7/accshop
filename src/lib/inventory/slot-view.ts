import { formatDate, formatMoney } from "@/lib/format";
import type { WarrantyView } from "@/lib/inventory/slots";

/** Picker labels: hint, supplier and actual cost. Never a secret. */
export function stockOptionLabels(
  rows: { id: string; hint: string; supplierName: string; costCents: number | null }[],
) {
  return rows.map((r) => ({
    id: r.id,
    label: `${r.hint} · ${r.supplierName} · ${r.costCents != null ? formatMoney(r.costCents) : "no cost set"}`,
  }));
}

export function assignedLabel(a: { stockHint: string | null; supplierName: string | null; unitCostCents: number | null }) {
  return `Stock ${a.stockHint ?? "•••"}${a.supplierName ? ` from ${a.supplierName}` : ""}${a.unitCostCents != null ? `, ${formatMoney(a.unitCostCents)}` : ""}`;
}

export function warrantyText(w: WarrantyView, now: Date = new Date()): string | null {
  if (!w.tracked) return "Warranty not tracked (logged before per-account warranty).";
  if (!w.endsAt) return w.fromOriginal ? "Warranty follows the original account." : "Warranty starts when delivered.";
  const suffix = w.fromOriginal ? " (kept from the original account)" : "";
  return now < w.endsAt
    ? `Warranty ends ${formatDate(w.endsAt)}${suffix}.`
    : `Warranty ended ${formatDate(w.endsAt)}${suffix}.`;
}
