/**
 * Who gets the verified stock first, worked out and never carried out. The
 * same orders and the same stock always give the same plan: the order that
 * was paid first comes first, and its key settles a tie. Nothing here
 * reserves, assigns or delivers.
 */
export type Need = {
  key: string;
  ref: string;
  who: string;
  href: string;
  paidAt: Date;
  /** Null when the record never said which product. */
  productId: string | null;
  /** Paid for and not delivered. */
  waiting: number;
  /** Of those, how many already have a stock account and only need handing over. */
  held: number;
};
export type Line = Need & { state: "hand_over" | "ready" | "part" | "short" | "choose"; fromStock: number; missing: number };
export type ProductPlan = { productId: string; ready: number; needed: number; missing: number; left: number };
export type Plan = { lines: Line[]; products: ProductPlan[]; waiting: number; held: number; canGo: number; missing: number; toChoose: number };

export function planFulfillment(needs: Need[], ready: Map<string, number>): Plan {
  const left = new Map(ready);
  const products = new Map<string, ProductPlan>();
  const product = (id: string) => {
    const p = products.get(id) ?? { productId: id, ready: Math.max(0, ready.get(id) ?? 0), needed: 0, missing: 0, left: 0 };
    products.set(id, p);
    return p;
  };
  const lines = needs
    .filter((n) => n.waiting > 0)
    .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((n): Line => {
      const held = Math.min(Math.max(0, n.held), n.waiting);
      const open = n.waiting - held;
      if (!open) return { ...n, held, state: "hand_over", fromStock: 0, missing: 0 };
      if (!n.productId) return { ...n, held, state: "choose", fromStock: 0, missing: 0 };
      const have = Math.max(0, left.get(n.productId) ?? 0);
      const fromStock = Math.min(have, open);
      left.set(n.productId, have - fromStock);
      const missing = open - fromStock;
      const p = product(n.productId);
      p.needed += open;
      p.missing += missing;
      return { ...n, held, fromStock, missing, state: !missing ? "ready" : fromStock || held ? "part" : "short" };
    });
  for (const p of products.values()) p.left = Math.max(0, left.get(p.productId) ?? 0);
  const sum = (f: (l: Line) => number) => lines.reduce((t, l) => t + f(l), 0);
  return {
    lines,
    products: [...products.values()].sort((a, b) => b.missing - a.missing || (a.productId < b.productId ? -1 : 1)),
    waiting: sum((l) => l.waiting),
    held: sum((l) => l.held),
    canGo: sum((l) => l.fromStock),
    missing: sum((l) => l.missing),
    toChoose: sum((l) => (l.state === "choose" ? l.waiting - l.held : 0)),
  };
}
