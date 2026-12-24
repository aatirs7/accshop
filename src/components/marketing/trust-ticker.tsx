const ICONS = ["✦", "✓", "★", "⚡", "◆", "✷"];

/**
 * Auto-scrolling marquee under the header on every page: plain facts about
 * every order, nothing that needs proof we don't have.
 */
export function TrustTicker() {
  const items = [
    "100K+ Follower Accounts",
    "Checked Before Delivery",
    "Affiliate Access Confirmed",
    "Full Account Ownership",
    "14-Day Warranty on Every Account",
    "Wholesale From 5 Accounts",
  ];
  // Duplicated so the -50% translate loops seamlessly.
  const loop = [...items, ...items];

  return (
    <div className="overflow-hidden border-b border-border/60 bg-brand-raised/50">
      <div className="flex w-max animate-marquee items-center gap-8 py-2.5">
        {loop.map((text, i) => (
          <span
            key={i}
            className="flex items-center gap-3 whitespace-nowrap text-xs font-medium uppercase tracking-wider text-muted-foreground"
          >
            <span className="text-brand-gold">{ICONS[i % ICONS.length]}</span>
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}
