"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActionResult } from "@/actions/admin/orders";
import {
  approveDraft,
  rejectDraft,
  resolveTicket,
  saveKnowledge,
  saveServerSetup,
  serverLayout,
  setKnowledgeStatus,
  setServerMode,
  setTicketPaused,
  syncServers,
} from "@/actions/admin/support";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

function useRun() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<ActionResult>, ok: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        after?.();
        router.refresh();
      } else toast.error(r.error);
    });
  return { pending, run };
}

const MODES = [
  { v: "off", label: "Off", hint: "The bot reads nothing and says nothing." },
  { v: "draft", label: "Drafts", hint: "The bot writes each reply. You approve before it is sent." },
  { v: "auto", label: "Auto", hint: "The bot answers on its own. Refunds, replacements, payments and account problems still come to you." },
] as const;

export function ModeSwitch({ serverId, mode }: { serverId: string; mode: string }) {
  const { pending, run } = useRun();
  const hint = MODES.find((m) => m.v === mode)?.hint;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="inline-flex rounded-full border bg-card p-1">
        {MODES.map((m) => (
          <button
            key={m.v}
            disabled={pending || m.v === mode}
            onClick={() => {
              if (m.v === "auto" && !window.confirm("Let the bot answer students on its own? Sensitive tickets still come to you.")) return;
              run(() => setServerMode(serverId, m.v), `Bot set to ${m.label}`);
            }}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-medium transition-colors",
              m.v === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

export function DraftCard({ draftId, body, escalate }: { draftId: string; body: string; escalate: boolean }) {
  const { pending, run } = useRun();
  const [text, setText] = useState(body);
  return (
    <div className="space-y-2">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(10, Math.max(3, text.split("\n").length + 1))} className="text-sm" />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {text !== body && <span className="mr-auto text-xs text-muted-foreground">Edited. The bot will learn from this once you approve it in Knowledge.</span>}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => rejectDraft(draftId), "Reply dropped")}>
          Don&apos;t send
        </Button>
        <Button size="sm" disabled={pending || !text.trim()} onClick={() => run(() => approveDraft(draftId, text), "Sent in Discord")}>
          {escalate ? "Send this holding reply" : "Send"}
        </Button>
      </div>
    </div>
  );
}

export function TicketControls({ ticketId, paused, resolved }: { ticketId: string; paused: boolean; resolved: boolean }) {
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {!resolved &&
        (paused ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setTicketPaused(ticketId, false), "The bot is back on this ticket")}>
            Hand back to the bot
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setTicketPaused(ticketId, true), "You have this ticket. The bot stays quiet.")}>
            I&apos;ll take it
          </Button>
        ))}
      {!resolved && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => resolveTicket(ticketId), "Marked solved")}>
          Mark solved
        </Button>
      )}
    </div>
  );
}

export function KnowledgeForm({ initial, onDone }: { initial?: { id: string; kind: string; title: string; body: string }; onDone?: () => void }) {
  const { pending, run } = useRun();
  const [kind, setKind] = useState(initial?.kind ?? "faq");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {[
          ["faq", "Question and answer"],
          ["guide", "Guide or fix"],
          ["instruction", "Rule for the bot"],
          ["example", "Example reply"],
        ].map(([v, l]) => (
          <button
            key={v}
            type="button"
            onClick={() => setKind(v)}
            className={cn("rounded-full border px-3 py-1 text-xs", kind === v ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground")}
          >
            {l}
          </button>
        ))}
      </div>
      <Input placeholder="Title, like: Account says 'too many attempts'" value={title} onChange={(e) => setTitle(e.target.value)} />
      <Textarea placeholder="Write it like you would explain it to a student." rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={pending}
          onClick={() =>
            run(() => saveKnowledge({ id: initial?.id, kind, title, body }), initial ? "Saved" : "Added. The bot uses it from the next ticket.", () => {
              if (!initial) {
                setTitle("");
                setBody("");
              }
              onDone?.();
            })
          }
        >
          {initial ? "Save" : "Add"}
        </Button>
      </div>
    </div>
  );
}

export function KnowledgeActions({ item }: { item: { id: string; kind: string; title: string; body: string; status: string } }) {
  const { pending, run } = useRun();
  const [editing, setEditing] = useState(false);
  if (editing) return <KnowledgeForm initial={item} onDone={() => setEditing(false)} />;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
        Edit
      </Button>
      {item.status !== "approved" && (
        <Button size="sm" disabled={pending} onClick={() => run(() => setKnowledgeStatus(item.id, "approved"), "Approved. The bot uses it now.")}>
          Approve
        </Button>
      )}
      {item.status !== "archived" && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setKnowledgeStatus(item.id, "archived"), "Removed")}>
          {item.status === "pending" ? "Don't use" : "Remove"}
        </Button>
      )}
    </div>
  );
}

export function SyncServersButton() {
  const { pending, run } = useRun();
  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => run(syncServers, "Servers checked")}>
      Check for servers
    </Button>
  );
}

export function ServerSetup({
  serverId,
  guildId,
  categories,
  staffRoles,
  prefix: initialPrefix,
}: {
  serverId: string;
  guildId: string;
  categories: string[];
  staffRoles: string[];
  prefix: string;
}) {
  const { pending, run } = useRun();
  const [layout, setLayout] = useState<Awaited<ReturnType<typeof serverLayout>> | undefined>(undefined);
  const [cats, setCats] = useState<string[]>(categories);
  const [roles, setRoles] = useState<string[]>(staffRoles);
  const [prefix, setPrefix] = useState(initialPrefix);
  useEffect(() => {
    serverLayout(guildId).then(setLayout);
  }, [guildId]);
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  if (layout === undefined) return <p className="text-sm text-muted-foreground">Looking at the server…</p>;
  if (layout === null) return <p className="text-sm text-muted-foreground">Could not reach the server. Is the bot still in it?</p>;
  return (
    <div className="space-y-5 text-left">
      <div className="space-y-2">
        <p className="text-sm font-medium">Ticket categories the bot may read</p>
        <p className="text-xs text-muted-foreground">Only channels inside these categories are ever read. Pick the one where account support tickets open.</p>
        <div className="flex flex-wrap gap-2">
          {layout.categories.map((c) => (
            <button
              key={c.id}
              onClick={() => toggle(cats, setCats, c.id)}
              className={cn("rounded-full border px-3 py-1 text-xs", cats.includes(c.id) ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground")}
            >
              {c.name} <span className="opacity-60">({c.channels})</span>
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Ticket channel names start with</p>
        <p className="text-xs text-muted-foreground">Skips other channels in the category, like the one with the open-a-ticket button. Leave empty to use every channel.</p>
        <Input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="ticket-" className="max-w-xs" />
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Team roles</p>
        <p className="text-xs text-muted-foreground">When someone with one of these roles writes in a ticket, the bot steps back on that ticket.</p>
        <div className="flex flex-wrap gap-2">
          {layout.roles.map((r) => (
            <button
              key={r.id}
              onClick={() => toggle(roles, setRoles, r.id)}
              className={cn("rounded-full border px-3 py-1 text-xs", roles.includes(r.id) ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground")}
            >
              {r.name}
            </button>
          ))}
        </div>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={pending} onClick={() => run(() => saveServerSetup(serverId, cats, roles, prefix), "Saved")}>
          Save
        </Button>
      </div>
    </div>
  );
}
