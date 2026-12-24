"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveDeliveryWindow } from "@/actions/admin/delivery-window";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function DeliveryWindowForm(p: { maxHours: number; targetMinHours: number; targetMaxHours: number; capacity: number | null; accepting: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form
      className="grid gap-4 sm:grid-cols-5"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        start(async () => {
          const r = await saveDeliveryWindow(data);
          if (r.ok) {
            toast.success("Saved. Buyers see it now.");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <div>
        <Label className="text-xs" htmlFor="maxHours">Deliver within (hours)</Label>
        <Input id="maxHours" name="maxHours" type="number" min={1} max={240} required defaultValue={p.maxHours} className="mt-1" />
      </div>
      <div>
        <Label className="text-xs" htmlFor="targetMinHours">Usual target from (hours)</Label>
        <Input id="targetMinHours" name="targetMinHours" type="number" min={1} max={240} required defaultValue={p.targetMinHours} className="mt-1" />
      </div>
      <div>
        <Label className="text-xs" htmlFor="targetMaxHours">Usual target to (hours)</Label>
        <Input id="targetMaxHours" name="targetMaxHours" type="number" min={1} max={240} required defaultValue={p.targetMaxHours} className="mt-1" />
      </div>
      <div>
        <Label className="text-xs" htmlFor="capacity">Most accounts waiting at once</Label>
        <Input id="capacity" name="capacity" type="number" min={0} max={10000} defaultValue={p.capacity ?? ""} placeholder="No limit" className="mt-1" />
      </div>
      <div>
        <Label className="text-xs" htmlFor="accepting">New orders</Label>
        <select id="accepting" name="accepting" defaultValue={p.accepting ? "yes" : "no"} className="mt-1 block h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm">
          <option className="bg-card" value="yes">Take orders</option>
          <option className="bg-card" value="no">Ask buyers to leave their email</option>
        </select>
      </div>
      <Button type="submit" disabled={pending} className="sm:col-span-5 sm:w-fit">{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
