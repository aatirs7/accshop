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
      "Pick an account and check out. We source it from our vetted supplier network, then email your login details straight to you. Every account includes a warmup guide and a 14-day warranty.",
    keywords: ["how", "work", "works", "process", "buy", "buying", "purchase", "start", "get started"],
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
    keywords: ["warranty", "guarantee", "replace", "replacement", "banned", "ban", "bans", "protect", "covered", "coverage", "claim"],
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
      "Yes. Every account's TikTok Shop Affiliate eligibility is confirmed before we deliver it.",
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
    keywords: ["affiliate", "refer", "referral", "commission", "earn", "make money", "payout", "referral code", "affiliate code"],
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
    question: "Where is my order?",
    answer:
      "Open the contact page and type your order code. You'll see if it is waiting for payment, being prepared or delivered. If you lost the code, email support@accshopp.com from the address you ordered with.",
    keywords: ["where is", "where's", "my order", "order status", "track", "tracking", "status", "order code", "not received", "haven't received", "didn't get", "didn't receive", "never got", "never received"],
    link: { href: "/contact", label: "Check my order" },
  },
  {
    question: "I can't log in",
    answer:
      "To follow an order you don't need to sign in here, just your order code. If TikTok doesn't accept the login details we sent, report it on the warranty page or email support@accshopp.com with your order code. Never send your password.",
    keywords: ["can't log in", "cant log in", "can't login", "cant login", "cannot log in", "cannot login", "can't sign in", "cant sign in", "log in", "sign in", "locked out", "wrong password", "password doesn't work", "password not working"],
    link: { href: "/warranty#claim", label: "Report a problem" },
  },
  {
    question: "Can I get my money back?",
    answer:
      "We replace the account first if something covered by the 14-day warranty goes wrong. The refund policy explains when a refund applies.",
    keywords: ["money back", "my money", "refund", "refunds", "cancel", "return"],
    link: { href: "/refund-policy", label: "Read the refund policy" },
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
export function withDeliveryAnswer(faq: FaqEntry, estimate: string, target: string): FaqEntry {
  return faq.question === "How fast is delivery?"
    ? { ...faq, answer: `Estimated delivery: ${estimate}. Our usual target: ${target}, which is a target and not a guarantee. We prepare and check your account first, then email your login details to you.` }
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
  // Matched from the start of a word, so "payments" finds "payment". Words under
  // four letters must match whole, so "ban" is not found in "bank". A phone's curly apostrophe counts as a plain one.
  const text = ` ${input.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9']+/g, " ").trim()} `;
  let best: FaqEntry | null = null;
  let bestScore = 0;
  for (const faq of FAQS) {
    let score = 0;
    for (const kw of faq.keywords) {
      if (text.includes(kw.length < 4 ? ` ${kw} ` : ` ${kw}`)) {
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
