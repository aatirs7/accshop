"use client";

import { useState, useTransition } from "react";
import { checkTickets } from "@/actions/admin/support";
import { Button } from "@/components/ui/button";

/** Compares every open ticket with Discord on request. Counts only, nothing saved. */
export function CheckEveryTicket({ serverId }: { serverId: string }) {
  const [text, setText] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const n = await checkTickets(serverId).catch(() => null);
            setText(n ? `Can be picked: ${n.ready}. Needs you to confirm: ${n.confirm}. Not ready yet: ${n.waiting}. Student left the server: ${n.left}. Not a private ticket: ${n.no}.${n.unread ? ` Not read this time: ${n.unread}. Try again in a minute.` : ""}` : "Discord could not be read. Try again in a minute.");
          })
        }
      >
        {pending ? "Checking, up to a minute" : "Check every ticket"}
      </Button>
      {text && (
        <p role="status" className="max-w-xl text-sm">
          {text}
        </p>
      )}
    </div>
  );
}
