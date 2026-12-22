"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  addPartnerMemberAction,
  removePartnerMemberAction,
  revokeMemberSessionsAction,
  setPartnerPortalAction,
} from "@/actions/admin/portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type MemberRow = {
  id: string;
  email: string;
  displayName: string;
  status: string;
  addedAt: string;
  removedAt: string | null;
  lastSignInAt: string | null;
  liveDevices: number;
};

const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }) : "";

/** Owner controls: portal switch for this partner, add, remove and sign out members. Sends nothing. */
export function PartnerMembers(props: {
  partnerId: string;
  partnerApproved: boolean;
  portalOpen: boolean;
  /** The main switch for the whole portal. Off: members can be prepared here, nobody can sign in. */
  portalOn: boolean;
  members: MemberRow[];
  emailCodesReady: boolean;
}) {
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const router = useRouter();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(done);
        router.refresh();
      } else toast.error((r as { error: string }).error);
    });
  const active = props.members.filter((m) => m.status === "active");
  const removed = props.members.filter((m) => m.status !== "active");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
        <div className="text-sm">
          <span className="font-medium">Portal for this partner: </span>
          {!props.portalOn ? (
            <span className="text-muted-foreground">Off for everyone. You can add members and set the look now; no one can sign in.</span>
          ) : props.portalOpen ? (
            <span className="text-brand-success">Open. Active members can sign in.</span>
          ) : (
            <span className="text-muted-foreground">Closed. No member can sign in.</span>
          )}
          {props.portalOn && !props.emailCodesReady && (
            <span className="block text-xs text-muted-foreground">Sign-in codes are not switched on yet, so no one can sign in even when it is open.</span>
          )}
        </div>
        <Button
          size="sm"
          variant={props.portalOpen ? "outline" : "default"}
          disabled={pending || (!props.portalOpen && (!props.partnerApproved || !props.portalOn))}
          onClick={() => {
            const msg = props.portalOpen
              ? "Close the portal for this partner? Every member is signed out until you open it again."
              : "Open the portal for this partner? Active members will be able to sign in. Nothing is sent to them.";
            if (!window.confirm(msg)) return;
            run(() => setPartnerPortalAction(props.partnerId, !props.portalOpen), props.portalOpen ? "Portal closed" : "Portal opened");
          }}
        >
          {props.portalOpen ? "Close portal" : "Open portal"}
        </Button>
      </div>

      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">No members yet.</p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {active.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{m.displayName}</span>
                <span className="block truncate text-xs text-muted-foreground">{m.email}</span>
                <span className="block text-xs text-muted-foreground">
                  Added {day(m.addedAt)}
                  {m.lastSignInAt ? `, last signed in ${day(m.lastSignInAt)}` : ", has not signed in"}
                  {`, ${m.liveDevices} ${m.liveDevices === 1 ? "device" : "devices"} signed in`}
                </span>
              </span>
              <span className="flex gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending || m.liveDevices === 0}
                  onClick={() => {
                    if (!window.confirm(`Sign ${m.displayName} out of every device? They stay a member.`)) return;
                    run(() => revokeMemberSessionsAction(props.partnerId, m.id), "Signed out of every device");
                  }}
                >
                  Sign out everywhere
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    if (!window.confirm(`Remove ${m.displayName}? They are signed out at once and can no longer sign in.`)) return;
                    run(() => removePartnerMemberAction(props.partnerId, m.id), "Member removed");
                  }}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <form
          className="space-y-3 rounded-lg border border-border/60 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const form = e.currentTarget;
            start(async () => {
              const r = await addPartnerMemberAction(fd);
              if (r.ok) {
                toast.success("Member added. Nothing was sent to them.");
                form.reset();
                setAdding(false);
                router.refresh();
              } else toast.error(r.error);
            });
          }}
        >
          <input type="hidden" name="partnerId" value={props.partnerId} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-xs" htmlFor="pm-name">Name</Label>
              <Input id="pm-name" name="displayName" required minLength={2} maxLength={80} className="mt-1" />
            </div>
            <div>
              <Label className="text-xs" htmlFor="pm-email">Their own email</Label>
              <Input id="pm-email" name="email" type="email" required className="mt-1" />
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirmed" className="mt-1" required />
            <span>I confirmed this person works with this partner and this email is their own, not a shared one.</span>
          </label>
          <p className="text-xs text-muted-foreground">
            Every member can see and do the same things. Nothing is emailed: tell them yourself when the portal is ready.
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>Add member</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <Button size="sm" variant="outline" disabled={!props.partnerApproved} onClick={() => setAdding(true)}>
          Add member
        </Button>
      )}

      {removed.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Removed members ({removed.length})</summary>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {removed.map((m) => (
              <li key={m.id}>
                {m.displayName}, removed {day(m.removedAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
