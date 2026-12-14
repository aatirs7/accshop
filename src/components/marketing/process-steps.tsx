const steps = (payStep: string) => [
  {
    n: "01",
    title: "Order & pay",
    body: payStep,
  },
  {
    n: "02",
    title: "We source & verify",
    body: "Your account is pulled from our vetted supplier network and checked for follower quality and affiliate eligibility.",
  },
  {
    n: "03",
    title: "Secure delivery",
    body: "Credentials are encrypted in storage and delivered straight to your email within 1-5 hours, along with our warmup guide.",
  },
  {
    n: "04",
    title: "14-day warranty",
    body: "Every account is covered for 14 days from delivery. Problem? We replace it.",
  },
];

export function ProcessSteps({ payStep }: { payStep: string }) {
  return (
    <ol className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
      {steps(payStep).map((s) => (
        <li key={s.n} className="relative flex flex-col items-center text-center">
          <span className="font-display text-5xl font-light text-brand-gold/30">
            {s.n}
          </span>
          <h3 className="mt-3 font-display text-lg font-semibold">{s.title}</h3>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {s.body}
          </p>
        </li>
      ))}
    </ol>
  );
}
