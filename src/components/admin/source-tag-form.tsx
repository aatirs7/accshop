"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createSourceTag } from "@/actions/admin/sources";
import { CHANNEL_LABEL, PLATFORMS, PLATFORM_LABEL, TAG_CHANNELS } from "@/lib/sources/constants";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyLinkButton } from "./wholesale";

const selectClass = "mt-1 h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

/** Make a tracked link for one LIVE, post or campaign. */
export function SourceTagForm({ linkBase }: { linkBase: string }) {
  const [pending, start] = useTransition();
  const [made, setMade] = useState<string | null>(null);
  const router = useRouter();
  return (
    <form
      className="space-y-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        start(async () => {
          const r = await createSourceTag(fd);
          if (r.ok) {
            toast.success("Link made");
            setMade(`${linkBase}${r.tag}`);
            form.reset();
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <Label className="text-xs" htmlFor="tag-label">Name</Label>
          <Input id="tag-label" name="label" required minLength={2} maxLength={80} placeholder="Tuesday evening LIVE" className="mt-1" />
        </div>
        <div>
          <Label className="text-xs" htmlFor="tag-channel">What it is for</Label>
          <select id="tag-channel" name="channel" className={selectClass}>
            {TAG_CHANNELS.map((c) => (
              <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>
            ))}
          </select>
        </div>
        <div>
          <Label className="text-xs" htmlFor="tag-platform">Platform</Label>
          <select id="tag-platform" name="platform" className={selectClass}>
            <option value="">Not set</option>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Only you see the name. The link itself carries a short random tag.</p>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Making..." : "Make link"}
      </Button>
      {made && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="break-all font-mono text-xs">{made}</span>
          <CopyLinkButton url={made} />
        </div>
      )}
    </form>
  );
}
