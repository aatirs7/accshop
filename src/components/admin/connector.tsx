"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { answerConnector, disconnectConnectorApp, setConnectorGroup, setConnectorSwitch } from "@/actions/admin/connector";
import type { ActionResult } from "@/actions/admin/orders";
import { Button } from "@/components/ui/button";
import type { Params } from "@/lib/connector/store";

function useRun() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast.success(done);
      else toast.error(r.error);
      router.refresh();
    });
  return { pending, run };
}

/** One tap either way. Turning off never asks first. */
export function ConnectorSwitch({ on }: { on: boolean }) {
  const { pending, run } = useRun();
  return (
    <Button
      variant={on ? "destructive" : "default"}
      className="h-11 w-full"
      disabled={pending}
      onClick={() => run(() => setConnectorSwitch(!on), on ? "Turned off. Every app is disconnected." : "Turned on")}
    >
      {pending ? "Saving..." : on ? "Turn off and disconnect everything" : "Turn on"}
    </Button>
  );
}

export function DisconnectApp({ id, name }: { id: string; name: string }) {
  const { pending, run } = useRun();
  return (
    <Button variant="outline" className="h-11" disabled={pending} aria-label={`Disconnect ${name}`} onClick={() => run(() => disconnectConnectorApp(id), "Disconnected")}>
      {pending ? "Working..." : "Disconnect"}
    </Button>
  );
}

/** One switch per group for one app. On asks first, because what the app then reads goes to OpenAI. Off never asks. */
export function GroupSwitch({ grantId, group, label, hint, on }: { grantId: string; group: string; label: string; hint: string; on: boolean }) {
  const { pending, run } = useRun();
  const [asking, setAsking] = useState(false);
  const set = (next: boolean) => {
    setAsking(false);
    run(() => setConnectorGroup(grantId, group, next), next ? "Switched on" : "Switched off");
  };
  return (
    <div className="space-y-3 border-t border-border/60 px-4 py-3">
      <div className="space-y-1 text-center">
        <p className="text-sm font-medium">
          {label} <span className="font-normal text-muted-foreground">{on ? "On" : "Off"}</span>
        </p>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      {asking ? (
        <div className="space-y-2">
          <p className="text-center text-sm">What ChatGPT reads here is sent to OpenAI. Switch it on?</p>
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-11" disabled={pending} onClick={() => set(true)}>
              Yes, switch on
            </Button>
            <Button variant="outline" className="h-11" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" className="h-11 w-full" disabled={pending} aria-label={`${on ? "Switch off" : "Switch on"} ${label}`} onClick={() => (on ? set(false) : setAsking(true))}>
          {pending ? "Saving..." : on ? "Switch off" : "Switch on"}
        </Button>
      )}
    </div>
  );
}

export function CopyAddress({ address }: { address: string }) {
  return (
    <div className="space-y-3">
      <p className="break-all rounded-lg border border-border/60 px-3 py-3 text-center font-mono text-sm">{address}</p>
      <Button
        variant="outline"
        className="h-11 w-full"
        onClick={() =>
          navigator.clipboard.writeText(address).then(
            () => toast.success("Address copied"),
            () => toast.error("Could not copy. Select the address and copy it by hand."),
          )
        }
      >
        Copy address
      </Button>
    </div>
  );
}

const ACCESS = [
  { value: "read", label: "Reads only", hint: "It can look at purchasing records. It cannot save anything." },
  { value: "write", label: "Reads and confirmed entries", hint: "It can also prepare a purchase order, a delivery, a payment you already made, or a reversal. Each one is saved only after you say yes to its preview." },
];

export function ApproveForm({ params }: { params: Params }) {
  const [state, action, pending] = useActionState(answerConnector.bind(null, params), {});
  return (
    <form action={action} className="space-y-3">
      <fieldset className="space-y-2">
        <legend className="sr-only">What it may do</legend>
        {ACCESS.map((a) => (
          <label key={a.value} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border/60 px-4 py-3 has-checked:border-primary">
            <input type="radio" name="access" value={a.value} defaultChecked={a.value === "read"} className="mt-1 size-4" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{a.label}</span>
              <span className="block text-sm text-muted-foreground">{a.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {state.error && (
        <p role="alert" className="text-center text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" name="answer" value="connect" className="h-11 w-full" disabled={pending}>
        Connect
      </Button>
      <Button type="submit" name="answer" value="no" variant="outline" className="h-11 w-full" disabled={pending}>
        Do not connect
      </Button>
    </form>
  );
}
