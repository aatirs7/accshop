import { decryptCredential, type EncryptedCredential } from "@/lib/crypto/credentials";
import { readStockField } from "@/lib/inventory/intake";
import { signInSteps, stockFieldsFor } from "@/lib/inventory/shared";

type Stock = EncryptedCredential & { id: string; reviewStatus: string; contactKind: string | null; codeMethod: string | null };

/**
 * Exactly what a buyer is shown for one stock account. Deliver checks with it
 * and the private page reads with it, so an account that can be sent can
 * always be opened. Throws when the details can't be read or something the
 * buyer needs to sign in is missing.
 */
export function buyerDetails(stock: Stock): { fields: { field: string; label: string; value: string }[]; steps: string[] } {
  const payload = decryptCredential(stock, stock.id);
  const wanted = stockFieldsFor(stock);
  const fields = wanted.flatMap((f) => {
    const value = readStockField(payload, f.field);
    return value ? [{ field: f.field, label: f.label, value }] : [];
  });
  // The username is for reference only. Everything else is a step in signing in.
  const missing = wanted.filter((f) => f.field !== "username" && !fields.some((x) => x.field === f.field));
  if (missing.length) throw new Error("incomplete");
  return { fields, steps: signInSteps(stock.contactKind ?? (stock.reviewStatus === "legacy_unverified" ? "email" : null), stock.codeMethod) };
}
