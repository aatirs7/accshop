"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { confirmArchiveWarranty, reopenArchiveWarranty } from "@/actions/admin/archive";
import type { ActionResult } from "@/actions/admin/orders";
import { ArchiveList, OwnerArchive, type OwnerRow } from "./archive-list";

/** The real archive, with the owner's two actions saved on the server. */
export function LiveArchive({ rows }: { rows: OwnerRow[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const save = (act: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const r = await act().catch(() => ({ ok: false as const, error: "That did not work. Nothing was changed. Try again." }));
      if (r.ok) toast.success(done);
      else toast.error(r.error);
      router.refresh();
    });
  return <OwnerArchive rows={rows} pending={pending} confirm={(ids) => save(() => confirmArchiveWarranty(ids), "Warranty year confirmed")} reopen={(id) => save(() => reopenArchiveWarranty(id), "Taken back")} />;
}

/** Invented rows. The buttons work on this screen only: nothing is sent or saved. */
export function PreviewArchive({ start: first }: { start: OwnerRow[] }) {
  const [rows, setRows] = useState(first);
  const [view, setView] = useState<"owner" | "partner">("owner");
  return (
    <div className="space-y-6">
      <div className="flex justify-center gap-2" role="group" aria-label="Whose view">
        {(["owner", "partner"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={`min-h-11 rounded-full border px-4 text-sm ${view === v ? "border-primary/60 bg-primary/15 font-medium" : "border-border/60 text-muted-foreground"}`}
          >
            {v === "owner" ? "What you see" : "What the partner sees"}
          </button>
        ))}
      </div>
      {view === "owner" ? (
        <OwnerArchive
          rows={rows}
          pending={false}
          confirm={(ids) => setRows(rows.map((r) => (ids.includes(r.id) ? { ...r, warrantyDay: r.warrantyReading, warrantyState: "confirmed" } : r)))}
          reopen={(id) => setRows(rows.map((r) => (r.id === id ? { ...r, warrantyDay: null, warrantyState: "needs_confirmation" } : r)))}
        />
      ) : (
        <ArchiveList rows={rows} />
      )}
    </div>
  );
}
