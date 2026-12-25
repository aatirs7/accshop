/** The buyer's version of the owner's approved "Login & Warmup Guide" (support knowledge, V10). */
const PARTS: { when: string; title: string; steps: string[] }[] = [
  {
    when: "Day 0",
    title: "Sign in once",
    steps: [
      "Update the official TikTok app first. Use a device you trust and a steady connection.",
      "Sign in the way your private page says. Get the code from the phone number or inbox shown there, and type it only into TikTok.",
      "If TikTok says maximum attempts reached, stop trying. If it offers Try another method or Need help logging in, you can use the password option there.",
      "Once you are in, open Settings and privacy, then Security and permissions, then Manage devices. Remove sessions that are not yours and keep the device you are on.",
    ],
  },
  {
    when: "First 48 to 50 hours",
    title: "Change nothing",
    steps: [
      "Stay signed in without a break. Signing out starts the wait again.",
      "Leave the username, profile photo, email, phone number and password as they are.",
      "Make no Shop changes yet. Use the app normally, with no spam and no sudden bursts of activity.",
    ],
  },
  {
    when: "After 48 to 50 hours",
    title: "Make it yours",
    steps: [
      "Update the profile name and photo when TikTok lets you.",
      "Came with an Outlook inbox? Keep that address linked. You can change the inbox password whenever you like.",
      "Came with a phone number? Add and verify an email of your own, check that recovery works, then replace the number when TikTok lets you.",
      "To hide old videos, open Settings and privacy, Manage posts, Manage post visibility. Pick up to 50 at a time and set them to Only me. Hiding is better than deleting.",
      "If TikTok says a change is blocked for security, stop and write to us.",
    ],
  },
  {
    when: "After 3 to 4 days",
    title: "Verify, then post",
    steps: [
      "Finish the identity and tax checks TikTok asks for, with your own true information.",
      "Then start with 1 to 3 videos a day for the first week and build up slowly.",
      "Add Shop links only after the warm-up and the checks are done.",
      "If Shop access is missing, send us a screenshot of the exact screen.",
    ],
  },
];

export function WarmUpGuide({ supportEmail }: { supportEmail: string }) {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-14 text-center sm:px-6">
      <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">ACCSHOPP</p>
      <h1 className="mt-3 text-balance font-display text-4xl font-medium text-brand-gold">Sign in and warm up</h1>
      <p className="mx-auto mt-4 max-w-lg text-balance text-muted-foreground">Take it slowly for the first days. Problems caused by skipping this guide are not covered by the warranty.</p>
      <div className="mt-10 space-y-5">
        {PARTS.map((p) => (
          <section key={p.when} className="rounded-2xl border border-border/60 bg-card/70 p-6">
            <p className="text-xs uppercase tracking-[0.18em] text-brand-gold">{p.when}</p>
            <h2 className="mt-1 font-display text-2xl">{p.title}</h2>
            <ul className="mx-auto mt-4 max-w-lg list-disc space-y-2 pl-5 text-left text-sm leading-relaxed text-muted-foreground">
              {p.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-10 text-sm text-muted-foreground">
        Stuck? Write to{" "}
        <a href={`mailto:${supportEmail}`} className="text-brand-gold underline">
          {supportEmail}
        </a>{" "}
        with your order code. Never send us a password or a code.
      </p>
    </div>
  );
}
