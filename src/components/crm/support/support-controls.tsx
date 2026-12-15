"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import type { ActionResult } from "@/actions/admin/orders";
import {
  approveDraft,
  handBackTickets,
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

export type OpenTicketRow = { id: string; name: string; opener: string | null; category: string | null; status: string; held: boolean; note: string; ago: string };

/** Open tickets with bulk "hand back to the bot". Only tickets a person has can be picked. */
export function OpenTickets({ rows }: { rows: OpenTicketRow[] }) {
  const { pending, run } = useRun();
  const [picked, setPicked] = useState<string[]>([]);
  const held = rows.filter((r) => r.held);
  const sel = picked.filter((id) => held.some((r) => r.id === id));
  const allPicked = held.length > 0 && sel.length === held.length;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const n = (k: number) => `${k} ticket${k === 1 ? "" : "s"}`;

  return (
    <div className="space-y-2">
      {held.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <label className="flex min-h-9 items-center gap-2 rounded-full border px-3 text-xs text-muted-foreground">
            <input type="checkbox" className="size-4 accent-brand-gold" checked={allPicked} onChange={() => setPicked(allPicked ? [] : held.map((r) => r.id))} />
            Select all with you ({held.length})
          </label>
          {sel.length > 0 && (
            <Button size="sm" disabled={pending} onClick={() => run(() => handBackTickets(sel), `${n(sel.length)} back with the bot`, () => setPicked([]))}>
              Hand back to bot ({sel.length})
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              if (window.confirm(`Hand all ${n(held.length)} you have back to the bot?`)) run(() => handBackTickets("all"), "All tickets are on bot mode", () => setPicked([]));
            }}
          >
            All tickets on bot mode
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-xl border bg-card">
        {rows.map((t) => (
          <div key={t.id} className={cn("flex items-center border-b border-border/50 text-sm last:border-0", sel.includes(t.id) && "bg-primary/5")}>
            {held.length > 0 && (
              <label className="flex min-h-11 shrink-0 cursor-pointer items-center self-stretch pl-4 pr-1">
                {t.held ? (
                  <input type="checkbox" className="size-4 accent-brand-gold" checked={sel.includes(t.id)} onChange={() => toggle(t.id)} aria-label={`Select ${t.name}`} />
                ) : (
                  <span className="size-4" aria-hidden />
                )}
              </label>
            )}
            <Link href={`/admin/support/${t.id}`} className={cn("flex min-w-0 flex-1 items-center gap-3 py-3 pr-4 transition-colors hover:bg-muted/40", held.length > 0 ? "pl-2" : "pl-4")}>
              <span className={cn("size-2 shrink-0 rounded-full", t.status === "escalated" ? "bg-brand-warning" : "bg-primary/60")} aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{t.name}</span>
                {t.opener && <span className="ml-2 text-muted-foreground">{t.opener}</span>}
                {t.category && <span className="ml-2 text-muted-foreground">· {t.category}</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {t.note} {t.ago}
              </span>
              <ArrowRight className="size-3 shrink-0 text-muted-foreground" />
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
}
