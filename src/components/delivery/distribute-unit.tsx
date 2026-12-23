"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { portalCheckSend, portalDistribute, portalFindTickets, portalStopSend } from "@/actions/portal-delivery";
import { SendStatus } from "@/components/delivery/send-status";
import { TicketPicker } from "@/components/delivery/ticket-picker";
import type { SendView } from "@/lib/delivery/distributions";

/** The live ends of the two parts below: real actions, then the page reads itself again. */
export function LivePicker({ slotId, unitLabel, replacement }: { slotId: string; unitLabel: string; replacement: boolean }) {
  const router = useRouter();
  const actions = useMemo(() => ({ find: portalFindTickets, send: portalDistribute, done: () => router.refresh() }), [router]);
  return <TicketPicker slotId={slotId} unitLabel={unitLabel} replacement={replacement} actions={actions} />;
}

export function LiveStatus({ send, replaced }: { send: SendView; replaced: boolean }) {
  return <SendStatus key={`${send.id}${send.state}`} send={send} replaced={replaced} stop={portalStopSend} check={portalCheckSend} />;
}
