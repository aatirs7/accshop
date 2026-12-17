"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { submitStockBatch } from "@/actions/supplier-portal";
import { MAX_BATCH_ROWS, signInSteps } from "@/lib/inventory/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Row = {
  key: number;
  username: string;
  accountPassword: string;
  contact: string;
  codeMethod: "code_link" | "mailbox_password";
  codeLink: string;
  mailboxPassword: string;
  mailboxConfirmed: boolean;
  errors: string[];
};

let nextKey = 1;
const blankRow = (): Row => ({
  key: nextKey++,
  username: "",
  accountPassword: "",
  contact: "",
  codeMethod: "code_link",
  codeLink: "",
  mailboxPassword: "",
  mailboxConfirmed: false,
  errors: [],
});

// Secret inputs: no autofill, no autocorrect, no password-manager capture.
const secretProps = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
  "data-1p-ignore": true,
  "data-lpignore": "true",
} as const;

export function SupplierBatchForm({
  token,
  products,
}: {
  token: string;
  products: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [productId, setProductId] = useState(products[0]?.id ?? "");
  const [rows, setRows] = useState<Row[]>(() => [blankRow()]);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch, errors: [] } : r)));

  const submit = () =>
    startTransition(async () => {
      setMessage(null);
      const res = await submitStockBatch({
        token,
        productId,
        rows: rows.map((r) => ({
          username: r.username,
          accountPassword: r.accountPassword,
          contact: r.contact,
          codeMethod: r.codeMethod,
          codeLink: r.codeMethod === "code_link" ? r.codeLink : "",
          mailboxPassword: r.codeMethod === "mailbox_password" ? r.mailboxPassword : "",
          mailboxConfirmed: r.mailboxConfirmed,
        })),
      });
      if (!res.ok) {
        setMessage({ tone: "error", text: res.error });
        return;
      }
      // Saved rows leave the form; refused rows stay with their reasons.
      const left: Row[] = [];
      let saved = 0;
      res.results.forEach((r, i) => {
        if (r.ok) saved++;
        else left.push({ ...rows[i], errors: r.errors });
      });
      setRows(left.length ? left : [blankRow()]);
      setMessage(
        left.length
          ? {
              tone: saved ? "ok" : "error",
              text: `${saved} saved. ${left.length} need a fix, see below.`,
            }
          : { tone: "ok", text: `${saved} saved. Each one shows as Pending verification until it is checked.` },
      );
      if (saved) router.refresh();
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-5"
    >
      {message && (
        <p
          role="status"
          className={
            message.tone === "ok"
              ? "rounded-md border border-brand-gold/40 bg-brand-gold/5 px-3 py-2 text-center text-sm text-brand-gold"
              : "rounded-md border border-destructive/40 px-3 py-2 text-center text-sm text-destructive"
          }
        >
          {message.text}
        </p>
      )}

      {products.length > 1 && (
        <div className="space-y-2">
          <Label htmlFor="productId">Account type</Label>
          <select
            id="productId"
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            className="block h-11 w-full rounded-md border border-input bg-transparent px-2 text-base sm:h-9 sm:text-sm"
          >
            {products.map((p) => (
              <option key={p.id} value={p.id} className="bg-card">
                {p.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {rows.map((r, i) => (
        <fieldset key={r.key} className="space-y-4 rounded-lg border border-border/60 p-4">
          <div className="flex items-center justify-between">
            <legend className="text-sm font-medium">Account {i + 1}</legend>
            {rows.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
              >
                Remove
              </Button>
            )}
          </div>

          {r.errors.length > 0 && (
            <ul className="space-y-1 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
              {r.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}

          <div className="space-y-2">
            <Label htmlFor={`u-${r.key}`}>Username (reference only)</Label>
            <Input id={`u-${r.key}`} value={r.username} onChange={(e) => update(r.key, { username: e.target.value })} {...secretProps} />
          </div>

          <div className="space-y-2">
            <Label htmlFor={`c-${r.key}`}>Email or phone number</Label>
            <Input
              id={`c-${r.key}`}
              inputMode="email"
              value={r.contact}
              onChange={(e) => update(r.key, { contact: e.target.value })}
              {...secretProps}
            />
            <p className="text-xs text-muted-foreground">The one the account signs in with.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`p-${r.key}`}>Account password (TikTok login)</Label>
            <Input id={`p-${r.key}`} value={r.accountPassword} onChange={(e) => update(r.key, { accountPassword: e.target.value })} {...secretProps} />
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium">How is the verification code reached?</p>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["code_link", "Code retrieval link"],
                  ["mailbox_password", "Email inbox password"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={`flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-2 text-center text-sm ${
                    r.codeMethod === value ? "border-primary text-foreground" : "border-border/60 text-muted-foreground"
                  }`}
                >
                  <input
                    type="radio"
                    name={`m-${r.key}`}
                    value={value}
                    checked={r.codeMethod === value}
                    onChange={() => update(r.key, { codeMethod: value })}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          {r.codeMethod === "code_link" ? (
            <div className="space-y-2">
              <Label htmlFor={`l-${r.key}`}>Code retrieval link</Label>
              <Input
                id={`l-${r.key}`}
                inputMode="url"
                placeholder="https://"
                value={r.codeLink}
                onChange={(e) => update(r.key, { codeLink: e.target.value })}
                {...secretProps}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor={`mp-${r.key}`}>Email inbox password (not the TikTok password)</Label>
              <Input
                id={`mp-${r.key}`}
                value={r.mailboxPassword}
                onChange={(e) => update(r.key, { mailboxPassword: e.target.value })}
                {...secretProps}
              />
            </div>
          )}

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={r.mailboxConfirmed}
              onChange={(e) => update(r.key, { mailboxConfirmed: e.target.checked })}
              className="mt-0.5 size-5 shrink-0"
            />
            <span>This email or phone is used only for this account and transfers with it.</span>
          </label>

          <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">How the student signs in</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              {signInSteps(r.contact.includes("@") ? "email" : r.contact ? "phone" : null, r.codeMethod).map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="mt-1">Never send one-time codes. They are entered by hand at sign-in.</p>
          </div>
        </fieldset>
      ))}

      <Button
        type="button"
        variant="outline"
        className="h-11 w-full"
        disabled={rows.length >= MAX_BATCH_ROWS}
        onClick={() => setRows((rs) => [...rs, blankRow()])}
      >
        Add another account
      </Button>
      <Button type="submit" disabled={pending || !productId} className="h-11 w-full">
        {pending ? "Saving…" : rows.length === 1 ? "Submit account" : `Submit ${rows.length} accounts`}
      </Button>
    </form>
  );
}
