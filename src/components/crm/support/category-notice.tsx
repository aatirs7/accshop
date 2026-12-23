import { CATEGORY_LIMIT, type CategoryHealth } from "@/lib/support/eligibility";

/** Speaks up when a ticket category is nearly full, or tickets open where nobody looks. */
export function CategoryNotice({ categories, overflow }: { categories: CategoryHealth[]; overflow: { name: string; tickets: number }[] }) {
  const lines = [
    ...overflow.map((o) => `${o.tickets} ${o.tickets === 1 ? "ticket is" : "tickets are"} in "${o.name}", which is not an approved category. The support bot does not read ${o.tickets === 1 ? "it" : "them"}.`),
    ...categories.filter((c) => c.level === "missing").map(() => "An approved category no longer exists in Discord."),
    ...categories.filter((c) => c.level === "full").map((c) => `"${c.name}" is full at ${c.channels} of ${CATEGORY_LIMIT}. New tickets open somewhere else until finished ones are closed.`),
    ...categories.filter((c) => c.level === "nearly full").map((c) => `"${c.name}" has ${c.channels} of ${CATEGORY_LIMIT} channels. Close finished tickets soon.`),
  ];
  if (!lines.length) return null;
  return (
    <ul role="status" className="mx-auto max-w-2xl space-y-1 rounded-xl border border-brand-gold/50 bg-card p-4 text-center text-sm">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}
