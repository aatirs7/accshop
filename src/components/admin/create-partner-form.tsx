"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import { createPartnerAction, linkPartnerEmailAction } from "@/actions/admin/partners";
import type { CreatePartnerResult, LinkContactResult } from "@/lib/partners/create";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Admin only: an approved wholesale partner without a public application. */
export function CreatePartnerForm({ defaultOpen = false }: { defaultOpen?: boolean } = {}) {
  const [open, setOpen] = useState(defaultOpen);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<CreatePartnerResult | null>(null);
  const [email, setEmail] = useState("");
  const router = useRouter();
  const hasEmail = email.trim().length > 0;

  if (result?.ok) {
    return (
      <div className="w-full space-y-3 rounded-lg border border-brand-success/50 p-4 text-center">
        <p className="font-medium">Partner created: {result.businessName}</p>
        <p className="text-sm text-muted-foreground">
          They are approved and can be picked in Create payment link now. Nothing was emailed to them.
          Set their wholesale pricing on the partner page.
        </p>
        <p className="text-sm text-muted-foreground">
          If you left the email empty, they have no login. You can add a contact email later on the partner page.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild size="sm">
            <Link href={`/admin/partners/${result.partnerId}`}>Open partner</Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setResult(null); setEmail(""); setOpen(false); }}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)}>
        <UserPlus />
        Create partner
      </Button>
    );
  }

  const existing = result && !result.ok ? result.existing : undefined;
  return (
    <form
      className="w-full space-y-3 rounded-lg border border-border/60 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = await createPartnerAction(fd);
          setResult(r);
          if (r.ok) {
            toast.success("Partner created");
            router.refresh();
          } else {
            toast.error(r.error);
          }
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label className="text-xs" htmlFor="cp-name">Business or display name *</Label>
          <Input id="cp-name" name="businessName" required minLength={2} maxLength={120} className="mt-1" />
        </div>
        <div>
          <Label className="text-xs" htmlFor="cp-email">Contact email (optional)</Label>
          <Input id="cp-email" name="email" type="email" maxLength={254} className="mt-1" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      {hasEmail && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="emailVerified" required />
          I have confirmed this email with the partner
        </label>
      )}
      <p className="text-xs text-muted-foreground">
        Creates an approved partner with no referral commission. Nothing is emailed and no password is set.
        Without an email the partner has no login, portal or referral access and is used only for payment links.
        If the name or email is already on file, nothing is created and you get a link to the existing record.
      </p>
      {result && !result.ok && (
        <div className="rounded-md border border-destructive/50 p-3 text-sm">
          <p>{result.error}</p>
          {existing && existing.kind === "partner" && (
            <Link href={existing.href} className="mt-1 inline-block underline">
              Open existing partner: {existing.name}
            </Link>
          )}
          {existing && existing.kind === "account" && existing.href !== "/admin/partners" && (
            <Link href={existing.href} className="mt-1 inline-block underline">
              Open existing account
            </Link>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Creating..." : "Create partner"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setResult(null); setEmail(""); setOpen(false); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Admin only: link a verified contact email to a partner created without one. */
export function LinkContactEmailForm({ partnerId }: { partnerId: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<LinkContactResult | null>(null);
  const router = useRouter();

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Add contact email
      </Button>
    );
  }

  const existing = result && !result.ok ? result.existing : undefined;
  return (
    <form
      className="mx-auto max-w-md space-y-3 rounded-lg border border-border/60 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("partnerId", partnerId);
        start(async () => {
          const r = await linkPartnerEmailAction(fd);
          setResult(r);
          if (r.ok) {
            toast.success("Contact email added");
            setOpen(false);
            router.refresh();
          } else {
            toast.error(r.error);
          }
        });
      }}
    >
      <div>
        <Label className="text-xs" htmlFor="lc-email">Contact email *</Label>
        <Input id="lc-email" name="email" type="email" required maxLength={254} className="mt-1" />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="emailVerified" required />
        I have confirmed this email with the partner
      </label>
      <p className="text-xs text-muted-foreground">
        Same partner, same payment links and history. Nothing is emailed and no password is set.
        After this they can sign in at the login page with this email, like any approved partner.
      </p>
      {result && !result.ok && (
        <div className="rounded-md border border-destructive/50 p-3 text-sm">
          <p>{result.error}</p>
          {existing && existing.kind === "partner" && (
            <Link href={existing.href} className="mt-1 inline-block underline">
              Open existing partner: {existing.name}
            </Link>
          )}
          {existing && existing.kind === "account" && existing.href !== "/admin/partners" && (
            <Link href={existing.href} className="mt-1 inline-block underline">
              Open existing account
            </Link>
          )}
        </div>
      )}
      <div className="flex justify-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving..." : "Add contact email"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setResult(null); setOpen(false); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
