"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionResult } from "@/actions/admin/orders";
import { BulkSaleForm, type BulkSaleEntry } from "./bulk-sale-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const centsToInput = (cents: number) => (cents / 100).toFixed(2);

/**
 * Edit, delete, or move a site order into bulk orders. Delete is soft: the
 * order moves to Failed / incomplete and can be restored. The server actions
 * arrive already bound to this order.
 */
export function OrderManage(props: {
  orderCode: string;
  quantity: number;
  totalCents: number;
  paidOn: string | null; // YYYY-MM-DD; null hides Edit (refunded orders)
  maxDay: string;
  bulkDraft: BulkSaleEntry;
  update: (fd: FormData) => Promise<ActionResult>;
  remove: () => Promise<ActionResult>;
  moveToBulk: (fd: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  return (
    <div className="flex flex-wrap gap-3">
      {props.paidOn && (
        <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
          Edit order
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={() => setMoveOpen(true)}>
        Move to bulk orders
      </Button>
      <Button
        variant="destructive"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (
            !window.confirm(
              `Delete ${props.orderCode}? It comes off your orders, revenue and profit, and any unpaid commission on it is cancelled. Nothing is erased: it moves to Failed / incomplete, where you can restore it.`,
            )
          )
            return;
          startTransition(async () => {
            const r = await props.remove();
            if (r.ok) {
              toast.success(`${props.orderCode} deleted`);
              router.replace("/admin/orders");
            } else {
              toast.error(r.error);
            }
          });
        }}
      >
        {pending ? "Deleting…" : "Delete order"}
      </Button>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit {props.orderCode}</DialogTitle>
            <DialogDescription>
              Changes update the revenue numbers on the Overview.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            action={(fd) =>
              startTransition(async () => {
                const r = await props.update(fd);
                if (r.ok) {
                  toast.success("Order updated");
                  setEditOpen(false);
                  router.refresh();
                } else {
                  toast.error(r.error);
                }
              })
            }
          >
            <div>
              <Label className="text-xs" htmlFor={fid("qty")}>Accounts</Label>
              <Input
                id={fid("qty")}
                name="quantity"
                type="number"
                min={1}
                step={1}
                required
                defaultValue={props.quantity}
                className="mt-1"
              />
            </div>
            <div>
              <Label className="text-xs" htmlFor={fid("total")}>Amount paid ($)</Label>
              <Input
                id={fid("total")}
                name="total"
                type="number"
                min={0}
                step="0.01"
                required
                defaultValue={centsToInput(props.totalCents)}
                className="mt-1"
              />
            </div>
            {props.paidOn && (
              <div>
                <Label className="text-xs" htmlFor={fid("paid")}>Paid on</Label>
                <Input
                  id={fid("paid")}
                  name="paidOn"
                  type="date"
                  required
                  max={props.maxDay}
                  defaultValue={props.paidOn}
                  className="mt-1"
                />
              </div>
            )}
            <div>
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Move {props.orderCode} to bulk orders</DialogTitle>
            <DialogDescription>
              This adds a bulk order with these numbers and takes the site
              order off your orders, so the sale is only counted once. The site
              order is kept on Failed / incomplete for your records. Check the
              coach name and numbers first.
            </DialogDescription>
          </DialogHeader>
          <BulkSaleForm
            entry={props.bulkDraft}
            submit={props.moveToBulk}
            submitLabel="Move to bulk orders"
            successText="Moved to bulk orders"
            onSaved={() => {
              setMoveOpen(false);
              router.replace("/admin");
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
