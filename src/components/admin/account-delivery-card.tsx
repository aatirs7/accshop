"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { answerUnclear, deliverAccounts, endPrivateLink, reserveForDelivery, retryDelivery, sendDeliveryAgain, sendNewLink, stopDelivery } from "@/actions/admin/account-delivery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StockOption } from "./account-slot";

export type DeliverUnit = { id: string; position: number; held: { id: string; label: string } | null; replacement: boolean; warranty: string };
export type DeliveryRow = {
  id: string;
  state: "sending" | "sent" | "uncertain" | "failed" | "cancelled";
  /** The newest email of this delivery: how it went, and whether its link still opens. */
  mail: { purpose: "first" | "reissue"; state: "sending" | "sent" | "uncertain" | "failed"; slow: boolean; retryable: boolean; tried: string };
  link: "live" | "expired" | "ended";
  to: string;
  units: string;
  handover: string;
  /** What the email service reported after it took the email. Null: it reported nothing, which says nothing. */
  arrival: { state: "delayed" | "arrived" | "bounced" | "complained"; at: string | null } | null;
  opened: string | null;
  expires: string;
  problem: string | null;
};

const ARRIVED = {
  delayed: "The email is held up on the way,",
  arrived: "The email reached their mail server",
  bounced: "The email bounced and did not arrive. Check the address with the buyer. Reported",
  complained: "The buyer's mail service marked it as spam. Reported",
};

type Answer = { ok: true; state?: string; linkState?: string } | { ok: false; error: string };

function useAct() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const act = (fn: () => Promise<Answer>, words: string | ((r: Extract<Answer, { ok: true }>) => void), after?: () => void) =>
    start(async () => {
      let r: Answer;
      try {
        r = await fn();
      } catch {
        toast.error("No answer came back. Refresh the page to see where this stands before you try again.");
        return;
      }
      if (!r.ok) toast.error(r.error);
      else {
        if (typeof words === "string") toast.success(words);
        else words(r);
        after?.();
      }
      router.refresh();
    });
  return { pending, act };
}

/** Says what really happened to the email, never more. */
const told = (r: Extract<Answer, { ok: true }>) => {
  if (r.linkState === "sent") toast.success("Sent to the buyer.");
  else if (r.linkState === "failed") toast.error("The email was not sent.");
  else toast.warning("We are not sure the email went out. See the delivery below.");
};

const fresh = () => crypto.randomUUID();
const selectClass = "h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm";

/** Pick the accounts, hold stock for them, read it over once, then one press sends it. */
export function AccountDeliveryCard(props: {
  orderId: string;
  orderCode: string;
  product: string;
  quantity: number;
  /** Null with a reason when the order's email can't receive a delivery. */
  recipient: string | null;
  recipientProblem: string | null;
  units: DeliverUnit[];
  options: StockOption[];
  deliveries: DeliveryRow[];
}) {
  const { pending, act } = useAct();
  const [picked, setPicked] = useState<string[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [review, setReview] = useState(false);
  // One per review: pressing twice, or again after a lost answer, is the same delivery.
  const key = useRef("");

  const chosen = props.units.filter((u) => picked.includes(u.id));
  // Each account gets a different one to start with, oldest first.
  const spare = props.options.filter((o) => !Object.entries(choice).some(([u, s]) => s === o.id && picked.includes(u)));
  const defaults = new Map(chosen.filter((u) => !u.held && !choice[u.id]).map((u, i) => [u.id, spare[i]?.id ?? ""]));
  const stockFor = (u: DeliverUnit) => u.held?.id ?? choice[u.id] ?? defaults.get(u.id) ?? "";
  const ready = chosen.length > 0 && chosen.every((u) => stockFor(u)) && new Set(chosen.map(stockFor)).size === chosen.length;
  const reviewing = review && chosen.length > 0 && chosen.every((u) => u.held);

  const hold = () => {
    const picks = chosen.map((u) => ({ deliverableId: u.id, stockAccountId: stockFor(u) }));
    act(
      () => reserveForDelivery(props.orderId, picks),
      () => {
        key.current = fresh();
        setReview(true);
      },
    );
  };
  const send = () =>
    act(
      () => deliverAccounts({ orderId: props.orderId, units: chosen.map((u) => ({ deliverableId: u.id, stockAccountId: u.held!.id })), recipient: props.recipient!, requestKey: key.current }),
      told,
      () => {
        setReview(false);
        setPicked([]);
        setChoice({});
      },
    );

  return (
    <div className="space-y-5 text-center">
      {props.units.length > 0 && props.recipientProblem && <p className="text-sm text-brand-warning">{props.recipientProblem}</p>}
      {props.units.length > 0 && props.recipient && !reviewing && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Pick the accounts that are ready. The buyer gets one email with a private link, never the sign-in details.</p>
          <ul className="mx-auto max-w-lg space-y-2 text-left">
            {props.units.map((u) => {
              const on = picked.includes(u.id);
              return (
                <li key={u.id} className={`rounded-lg border p-3 ${on ? "border-brand-gold/60" : "border-border/60"}`}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3">
                    <input type="checkbox" className="size-5 accent-brand-gold" checked={on} onChange={() => setPicked((p) => (on ? p.filter((x) => x !== u.id) : [...p, u.id]))} />
                    <span className="min-w-0">
                      <span className="font-medium">Account {u.position}</span>
                      {u.replacement && <span className="ml-2 text-xs text-brand-warning">replacement</span>}
                      <span className="block break-words text-xs text-muted-foreground">{u.held ? `Holds ${u.held.label}` : "No stock account yet"}</span>
                    </span>
                  </label>
                  {on && !u.held && (
                    <label className="mt-2 block text-xs text-muted-foreground">
                      Approved stock for account {u.position}
                      <select className={selectClass} value={stockFor(u)} onChange={(e) => setChoice((c) => ({ ...c, [u.id]: e.target.value }))}>
                        <option value="" className="bg-card">
                          {props.options.length ? "Choose one" : "No approved stock left"}
                        </option>
                        {props.options.map((o) => (
                          <option key={o.id} value={o.id} className="bg-card">
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </li>
              );
            })}
          </ul>
          <Button className="h-11" disabled={pending || !ready} onClick={hold}>
            {pending ? "One moment" : chosen.some((u) => !u.held) ? "Hold this stock and review" : "Review"}
          </Button>
        </div>
      )}

      {reviewing && props.recipient && (
        <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-brand-gold/60 p-4 sm:p-6">
          <p className="font-display text-xl">Read this over, then deliver</p>
          <dl className="space-y-3 text-sm">
            <Line label="Goes to">
              <span className="break-all font-medium">{props.recipient}</span>
            </Line>
            <Line label="Order">
              {props.orderCode}, {props.product}
            </Line>
            <Line label="In this delivery">
              {chosen.length} of {props.quantity} {props.quantity === 1 ? "account" : "accounts"}
            </Line>
            {chosen.map((u) => (
              <Line key={u.id} label={`Account ${u.position}`}>
                {u.held!.label}
                <span className="block text-xs text-muted-foreground">{u.warranty}</span>
              </Line>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">The email goes out as soon as you press Deliver. The accounts are marked delivered once it has been sent.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button className="h-11 min-w-36" disabled={pending} onClick={send}>
              {pending ? "Delivering" : `Deliver ${chosen.length} ${chosen.length === 1 ? "account" : "accounts"}`}
            </Button>
            <Button className="h-11" variant="ghost" disabled={pending} onClick={() => setReview(false)}>
              Go back
            </Button>
          </div>
        </div>
      )}

      {props.deliveries.length > 0 && (
        <ul className="mx-auto max-w-lg space-y-3">
          {props.deliveries.map((d) => (
            <DeliveryItem key={d.id} d={d} recipient={props.recipient} />
          ))}
        </ul>
      )}
      {!props.units.length && !props.deliveries.length && <p className="text-sm text-muted-foreground">Every account on this order was already handed over.</p>}
    </div>
  );
}

const Line = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="text-xs uppercase tracking-wider text-muted-foreground">{label}</dt>
    <dd>{children}</dd>
  </div>
);

const TITLES = { sending: "Sending", sent: "Delivered", uncertain: "Not sure it arrived", failed: "Email not sent", cancelled: "Cancelled" } as const;

function DeliveryItem({ d, recipient }: { d: DeliveryRow; recipient: string | null }) {
  const { pending, act } = useAct();
  const router = useRouter();
  const [renew, setRenew] = useState(false);
  const [checked, setChecked] = useState("");
  const waiting = d.mail.state === "sending" && !d.mail.slow;
  const unclear = d.mail.state === "uncertain" || (d.mail.state === "sending" && d.mail.slow);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [waiting, router]);
  const title = d.state === "sending" && unclear ? TITLES.uncertain : TITLES[d.state];
  const tone = d.state === "sent" ? "text-brand-success" : d.state === "cancelled" ? "text-muted-foreground" : "text-brand-warning";
  return (
    <li className="space-y-2 rounded-lg border border-border/60 p-4 text-sm">
      <p className={`font-medium ${tone}`}>{title}</p>
      <p>
        {d.units}, to <span className="break-all">{d.to}</span>
      </p>
      {d.state === "sent" && (
        <p className="text-xs text-muted-foreground">
          Handed over {d.handover}. {d.opened ? `Opened by the buyer ${d.opened}.` : "Not opened yet."} {d.link === "live" ? `The link works until ${d.expires}.` : d.link === "expired" ? "The link ran out." : "The link was ended."}
        </p>
      )}
      {d.state === "sent" && d.arrival && !d.opened && (
        <p className={`text-xs ${d.arrival.state === "bounced" || d.arrival.state === "complained" ? "font-medium text-destructive" : "text-muted-foreground"}`}>{ARRIVED[d.arrival.state]}{d.arrival.at ? ` ${d.arrival.at}.` : "."}</p>
      )}
      {d.state === "failed" && <p className="text-xs text-muted-foreground">Nothing was marked delivered and no warranty started. {d.problem}</p>}
      {waiting && <p className="text-xs text-muted-foreground">The email is on its way out. This refreshes by itself.</p>}
      {unclear && (
        <>
          <p className="text-xs text-muted-foreground">
            {d.mail.purpose === "reissue" ? "The email with the new link" : "The email"} got no clear answer {d.mail.tried}, so it may or may not have arrived.{" "}
            {d.mail.retryable ? "Trying again is safe: it is the same email, and it reaches the buyer once." : "It is too late to try the same email safely, so ask the buyer."}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {d.mail.retryable && (
              <Button className="h-11" disabled={pending} onClick={() => act(() => retryDelivery(d.id), told)}>
                Try again
              </Button>
            )}
            <Button className="h-11" variant="outline" disabled={pending} onClick={() => act(() => answerUnclear(d.id, "arrived"), "Saved. The buyer has it.")}>
              The buyer has it
            </Button>
            <Button className="h-11" variant="outline" disabled={pending} onClick={() => act(() => answerUnclear(d.id, "lost"), "Saved. That link no longer works.")}>
              It did not arrive
            </Button>
          </div>
        </>
      )}
      {d.state === "failed" && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="h-11" disabled={pending} onClick={() => act(() => sendDeliveryAgain(d.id), told)}>
            Send it again
          </Button>
          <Button className="h-11" variant="outline" disabled={pending} onClick={() => act(() => stopDelivery(d.id), "Cancelled. The accounts keep their stock.")}>
            Cancel this delivery
          </Button>
        </div>
      )}
      {d.state === "sent" && !unclear && !waiting && (
        <>
          {d.mail.state === "failed" && d.mail.purpose === "reissue" && <p className="text-xs text-brand-warning">The email with the new link was not sent. {d.problem}</p>}
          {!renew ? (
            <div className="flex flex-wrap justify-center gap-2">
              {recipient && (
                <Button className="h-11" variant="outline" disabled={pending} onClick={() => setRenew(true)}>
                  Send a new link
                </Button>
              )}
              {d.link === "live" && (
                <Button className="h-11" variant="ghost" disabled={pending} onClick={() => act(() => endPrivateLink(d.id), "Ended. That link no longer opens.")}>
                  End the link
                </Button>
              )}
            </div>
          ) : (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                act(() => sendNewLink(d.id, recipient!, checked), told, () => {
                  setRenew(false);
                  setChecked("");
                });
              }}
            >
              <p className="text-xs text-muted-foreground">
                Goes to <span className="break-all">{recipient}</span>. The old link stops now. The delivery date and warranty stay the same.
              </p>
              <Input className="h-11 text-center" value={checked} maxLength={200} onChange={(e) => setChecked(e.target.value)} placeholder="How did you make sure it is the buyer?" aria-label="How did you make sure it is the buyer?" />
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="submit" className="h-11" disabled={pending || checked.trim().length < 3}>
                  {pending ? "Sending" : "Send the new link"}
                </Button>
                <Button type="button" className="h-11" variant="ghost" disabled={pending} onClick={() => setRenew(false)}>
                  Not now
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </li>
  );
}
