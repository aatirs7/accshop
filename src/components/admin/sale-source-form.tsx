"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionResult } from "@/actions/admin/orders";
import type { SourceDraft, TagOption } from "@/lib/sources/constants";
import { Button } from "@/components/ui/button";
import { SourceFields } from "./source-fields";

/** Correct the source on an order's own page. */
export function SaleSourceForm({ source, tags, save }: { source: SourceDraft; tags: TagOption[]; save: (fd: FormData) => Promise<ActionResult> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = await save(fd);
          if (r.ok) {
            toast.success("Source saved");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <SourceFields source={source} tags={tags} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Saving..." : "Save source"}
      </Button>
    </form>
  );
}
