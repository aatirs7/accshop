"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManualOrderForm, type ManualOrderEntry, type SupplierOption } from "./manual-order-form";
import { BulkSaleForm, type BulkSaleEntry } from "./bulk-sale-form";
import type { TagOption } from "@/lib/sources/constants";

/** "Edit" button that opens the manual-order form pre-filled in a dialog. */
export function EditManualOrderButton({ entry, suppliers, tags }: { entry: ManualOrderEntry; suppliers: SupplierOption[]; tags: TagOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Edit manual order</DialogTitle>
            <DialogDescription>
              Changes update the revenue and profit everywhere this order is counted.
            </DialogDescription>
          </DialogHeader>
          <ManualOrderForm entry={entry} suppliers={suppliers} tags={tags} onSaved={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Edit" button that opens the bulk-order form pre-filled in a dialog. */
export function EditBulkSaleButton({ entry, tags }: { entry: BulkSaleEntry; tags: TagOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Edit bulk order</DialogTitle>
            <DialogDescription>
              Changes update the revenue and profit numbers at the top.
            </DialogDescription>
          </DialogHeader>
          <BulkSaleForm entry={entry} tags={tags} onSaved={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
