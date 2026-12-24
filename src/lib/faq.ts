import { AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS } from "@/lib/affiliates/constants";
import { formatMoney } from "@/lib/format";

export interface FaqEntry {
  /** Short label shown as a tappable quick-question chip. */
  question: string;
  /** Answer, plain text. Keep it concise and factual. */
  answer: string;
  /** Lowercase keywords used to match free-typed questions. */
  keywords: string[];
  /** Optional in-app link offered alongside the answer. */
  link?: { href: string; label: string };
}

export const FAQS: FaqEntry[] = [
  {
    question: "How does it work?",
    answer:
      "Pick an account and check out securely by card. We source it from our vetted supplier network, then email your login details straight to you. Every account includes a warmup guide and a 14-day warranty.",
    keywords: ["how", "work", "works", "process", "buy", "purchase", "start", "get started"],
    link: { href: "/accounts", label: "Browse accounts" },
  },
  {
    question: "How fast is delivery?",
    answer:
      "We prepare and check your account after your payment clears, then email your login details to you. The current delivery estimate is on the product page and at checkout, before you pay.",
    keywords: ["fast", "delivery", "deliver", "long", "time", "when", "receive", "wait", "how long", "quick", "speed", "email"],
  },
  {
    question: "What payment methods do you accept?",
    answer:
      "You can pay with PayPal or Venmo, whichever you prefer. Pick one at checkout and we'll give you the payment link plus your order code to put in the note.",
    keywords: ["pay", "payment", "card", "zelle", "crypto", "paypal", "venmo", "cashapp", "cash app", "method", "checkout", "stripe", "debit", "credit"],
  },
  {
    question: "What does the warranty cover?",
    answer:
      "Every account has a 14-day replacement warranty from delivery. If it's banned, restricted from TikTok Shop Affiliate, or not as described, we replace it. Issues from breaking TikTok's rules or skipping the warmup guide aren't covered.",
    keywords: ["warranty", "guarantee", "replace", "replacement", "banned", "ban", "refund", "protect", "covered", "coverage", "claim"],
    link: { href: "/warranty", label: "Read the warranty policy" },
  },
  {
    question: "Can an account get banned?",
    answer:
      "TikTok decides that, so nobody can promise it won't happen. We check each account before delivery and include a warmup guide. If an account is banned within 14 days of delivery and the guide and TikTok's rules were followed, the warranty replaces it.",
    keywords: ["safe", "ban", "risk", "bot", "bots", "organic", "real", "followers", "quality", "legit", "safety", "secure"],
  },
  {
    question: "Can I use it for TikTok Shop?",
    answer:
      "Yes. Every account's TikTok Shop Affiliate eligibility is confirmed before we deliver it. If you want it fully enabled, choose the 'Enable TikTok Shop' option on the product page.",
    keywords: ["tiktok shop", "shop", "affiliate", "monetize", "sell", "commission", "eligible", "eligibility"],
  },
  {
    question: "Do I fully own the account?",
    answer:
      "Yes, 100%. You can change the password right away. TikTok requires a 48-hour wait after first login before you can update the recovery email and other recovery details, that's TikTok's own security rule. It's entirely yours after delivery.",
    keywords: ["own", "ownership", "mine", "change", "login", "email", "password", "recovery", "control"],
  },
  {
    question: "How are login credentials delivered?",
    answer:
      "By email. Once your payment is confirmed and the account is ready, we email your username, password, and linked email. Change the password right away and save it somewhere safe. TikTok won't let you update the recovery email until 48 hours after your first login.",
    keywords: ["credential", "credentials", "login", "delivered", "password", "email", "details", "receive"],
  },
  {
    question: "Can I earn by referring people?",
    answer:
      `Yes! Join the affiliate program free, pick your own code, and earn ${formatMoney(AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS)} for every account sold with it. ACCSHOPP pays you out directly, and you track every sale in your affiliate dashboard.`,
    keywords: ["affiliate", "refer", "referral", "commission", "earn", "code", "money", "payout"],
    link: { href: "/affiliates", label: "Become an affiliate" },
  },
  {
    question: "Do you offer bulk or partner pricing?",
    answer:
      "Yes. Orders of 5 or more accounts get private wholesale pricing based on your volume. Referral commission is separate and only applies when someone you refer buys at the retail price.",
    keywords: ["bulk", "wholesale", "partner", "coach", "mentor", "volume", "quantity", "reseller", "program"],
    link: { href: "/bulk", label: "Ask for wholesale pricing" },
  },
  {
    question: "How do I contact support?",
    answer:
      "Email support@accshopp.com with your order code and we'll help, whether it's a question before buying, delivery, or a warranty claim.",
    keywords: ["contact", "support", "help", "reach", "email", "talk", "human", "message", "question", "warranty"],
    link: { href: "/contact", label: "Contact support" },
  },
];

/** The delivery answer with the estimate the shop shows right now. */
export function withDeliveryAnswer(faq: FaqEntry, estimate: string): FaqEntry {
  return faq.question === "How fast is delivery?"
    ? { ...faq, answer: `The current estimate is ${estimate} after payment. We prepare and check your account first, then email your login details to you.` }
    : faq;
}

export const FAQ_GREETING =
  "Hi! I'm the ACCSHOPP assistant. Ask me about delivery, payments, warranty, or bulk pricing, or tap a question below.";

export const FAQ_FALLBACK =
  "I'm not totally sure about that one. The quickest way to get a solid answer is our team, they reply fast.";

/**
 * Curated keyword matcher. Scores each FAQ by how many of its keywords appear
 * in the user's message; returns the best match, or null for the fallback.
 */
export function matchFaq(input: string): FaqEntry | null {
  const text = ` ${input.toLowerCase()} `;
  let best: FaqEntry | null = null;
  let bestScore = 0;
  for (const faq of FAQS) {
    let score = 0;
    for (const kw of faq.keywords) {
      if (text.includes(` ${kw} `) || text.includes(kw)) {
        // Longer keyword phrases are stronger signals.
        score += kw.includes(" ") ? 3 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = faq;
    }
  }
  return bestScore > 0 ? best : null;
}

/** The payment answer for whichever checkout is live (see payments/copy). */
export function withPaymentAnswer(faq: FaqEntry, paymentAnswer: string): FaqEntry {
  return faq.question === "What payment methods do you accept?" ? { ...faq, answer: paymentAnswer } : faq;
}
