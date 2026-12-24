import { BulkInquiryForm } from "@/components/marketing/inquiry-forms";
import { publicPage } from "@/lib/seo";

export const metadata = publicPage("/bulk", "Wholesale for coaches and teams", "Order 5 or more TikTok affiliate accounts for your students or team. Pricing is private. Send an inquiry for a quote and a delivery estimate.");

export default function BulkPage() {
  return (
    <main className="bg-atmosphere">
      <div className="mx-auto max-w-3xl px-4 py-20 sm:px-6">
        <div className="text-center">
          <p className="text-sm uppercase tracking-[0.2em] text-brand-gold">
            Wholesale
          </p>
          <h1 className="mt-2 font-display text-4xl font-medium sm:text-5xl">
            Wholesale for coaches and teams
          </h1>
          <p className="mx-auto mt-4 max-w-xl leading-relaxed text-muted-foreground text-balance">
            For orders of 5 or more accounts. Pricing is private and depends on
            your volume. Tell us what you need and we&apos;ll reply with a
            quote and a delivery estimate.
          </p>
        </div>
        <ul className="mx-auto mt-8 grid max-w-xl gap-3 text-sm text-muted-foreground sm:grid-cols-2">
          {["Your own price for your volume", "A private payment link for each order", "Every account checked before handover", "14-day replacement warranty"].map((x) => (
            <li key={x}>✓ {x}</li>
          ))}
        </ul>
        <div className="mt-10 rounded-2xl border border-border/60 bg-card/60 p-8">
          <BulkInquiryForm />
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Want recurring weekly supply plus referral commissions? Check the{" "}
          <a href="/partners" className="text-brand-gold underline">
            partner program
          </a>
          .
        </p>
      </div>
    </main>
  );
}
