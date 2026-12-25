import { z } from "zod";

/**
 * All server secrets pass through here. Values marked optional are only
 * required for the features that use them (Stripe, email) and are checked
 * again at point of use so dev can run without live keys.
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  // "pglite" (embedded dev DB) or a postgres:// URL (Neon in prod)
  DATABASE_URL: z.string().default("pglite"),
  AUTH_SECRET: z.string().min(16),
  RESEND_API_KEY: z.string().optional(),
  // Which kinds of email may go out, separated by commas (see src/lib/email/resend.ts).
  // Empty means none, even with a key, so one kind can be switched on by itself.
  EMAIL_KINDS: z.string().default(""),
  // Lets the email service report what arrived and what bounced (POST /api/webhooks/email). Not set: closed.
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  EMAIL_FROM: z.string().default("ACCSHOPP <onboarding@resend.dev>"),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // Web push (admin "new sale" / "new order" alerts). Defaulted so the
  // "Enable alerts" button works out of the box without a Vercel env var
  // step; override with your own pair (`npx web-push generate-vapid-keys`)
  // if you ever need to invalidate existing subscriptions.
  VAPID_PUBLIC_KEY: z
    .string()
    .default(
      "BDoSUnC-arWv6R3RdxBJ1m2LF6Q56qx_XdIZdONk3DKakj9ig93B2lWGSbL-DJju2-us6u94rM-phPQNTEO9Pcg",
    ),
  VAPID_PRIVATE_KEY: z
    .string()
    .default("PRxL_X9Rxg9cQT4yxa7ZHw6OY60MukHuRSkeFHbneLQ"),
  // 32 bytes, base64, encrypts delivered account credentials at rest
  CREDENTIAL_KEY_V1: z.string().min(40),
  CREDENTIAL_KEY_VERSION: z.coerce.number().int().default(1),
  ADMIN_EMAILS: z.string().default(""),
  // The owner's own sign-in email, or several with commas. Only an admin
  // listed here can turn on or approve the purchasing connection. The admin
  // role alone is not enough, because it is shared. Empty: nobody can.
  CONNECTOR_OWNER_EMAILS: z.string().default(""),
  APP_URL: z.string().default("http://localhost:3000"),
  ZELLE_RECIPIENT_NAME: z.string().default("ACCSHOP"),
  ZELLE_RECIPIENT_HANDLE: z.string().default("payments@accshop.example"),
  // Pay-by-app rails (PayPal / Venmo / Cash App). These are the live rails
  // while card checkout is paused. Each is the owner's own payment link, set
  // an empty string to hide that option at checkout.
  PAYPAL_PAY_URL: z.string().default("https://www.paypal.me/AashirSiddiqui"),
  VENMO_PAY_URL: z.string().default("https://venmo.com/u/Aashir-Siddiqui"),
  CASHAPP_PAY_URL: z.string().default("https://cash.app/$AashirSiddiqui"),
  // Support address shown to buyers post-purchase and in emails.
  SUPPORT_EMAIL: z.string().default("support@accshopp.com"),
  CRON_SECRET: z.string().optional(),
  // "on" shows the owner's real orders on What orders are waiting for. Otherwise the page shows invented ones.
  FULFILLMENT_VIEW: z.string().default(""),
  // Read-only business summary for the owner's ASID workspace
  // (GET /api/feeds/asid). Not set: the feed is closed.
  ASID_FEED_SECRET: z.string().optional(),
  // Ask AI (the CRM assistant). Billed per question; capped per day.
  ANTHROPIC_API_KEY: z.string().optional(),
  ASSISTANT_DAILY_LIMIT: z.coerce.number().int().positive().default(300),
  // AI Discord support bot ("ACCSHOPP Support"). Without a token the bot is idle.
  DISCORD_BOT_TOKEN: z.string().optional(),
  // Discord user ids DMed when a ticket needs a person or the bot starts on a ticket (comma separated). Default: Aashir.
  SUPPORT_ALERT_DISCORD_USER_IDS: z.string().default("466809026550693889"),
  SUPPORT_BOT_DAILY_LIMIT: z.coerce.number().int().positive().default(400),
  // Social-proof display knobs. The account count added on top of the REAL
  // paid count so a new store can show a credible baseline without fabricating
  // individual orders; set to 0 to show only real sales.
  SOCIAL_PROOF_ACCOUNTS_BASE: z.coerce.number().int().default(0),
  SOCIAL_PROOF_RATING: z.string().default("4.8"),
  // Email-capture discount, in cents ($10 off by default).
  DISCOUNT_AMOUNT_CENTS: z.coerce.number().int().default(1000),
  // Partner portal. OFF unless exactly "on". Off: every portal page 404s and
  // every member action refuses. The owner can still prepare members, the
  // look and the preview in admin.
  PARTNER_PORTAL: z.string().default(""),
  // Portal sign-in by emailed one-time code. OFF unless exactly "on", and
  // only usable when a portal email sender is configured (below).
  // The owner's WhatsApp business number with its country code. Not set, or not
  // a full number: WhatsApp appears nowhere on the shop.
  WHATSAPP_NUMBER: z.string().default(""),
  PARTNER_PORTAL_EMAIL_CODES: z.string().default(""),
  // Self-service wholesale ordering inside the portal. OFF unless exactly
  // "on", so a pilot can start with the workspace only.
  PARTNER_PORTAL_CHECKOUT: z.string().default(""),
  // Bringing the owner's old delivery sheet into the archive. OFF unless
  // exactly "on". Off: no import button, and every import action refuses.
  HISTORICAL_IMPORT: z.string().default(""),
  // The archive inside the partner portal, each organization seeing its own.
  // OFF unless exactly "on", and it needs PARTNER_PORTAL too.
  HISTORICAL_ARCHIVE_PORTAL: z.string().default(""),

  // Ticket delivery. Three separate switches, each OFF unless exactly "on"
  // here AND switched on in the database (src/lib/delivery/config.ts).
  // Saving the owner's confirmation for unclear tickets, and the nightly comparison:
  TICKET_COMPARISON: z.string().default(""),
  // The student's claim page, and posting the notice in the ticket:
  UNIT_CLAIMS: z.string().default(""),
  // The partner's Distribute action (also needs PARTNER_PORTAL and UNIT_CLAIMS):
  PARTNER_DISTRIBUTION: z.string().default(""),
  // "Sign in with Discord" on the claim page. Without both it stays closed.
  DISCORD_CLIENT_ID: z.string().optional(),
  DISCORD_CLIENT_SECRET: z.string().optional(),
  // A sender used ONLY for portal sign-in codes, so switching portal codes on
  // does not switch on every other email the shop can send. Falls back to
  // nothing: RESEND_API_KEY is deliberately not reused.
  PORTAL_RESEND_API_KEY: z.string().optional(),
  PORTAL_EMAIL_FROM: z.string().optional(),
  // Optional reply-to for portal sign-in emails, e.g. a support inbox.
  PORTAL_EMAIL_REPLY_TO: z.string().email().optional().or(z.literal("").transform(() => undefined)),
});

export const env = envSchema.parse(process.env);

export const adminEmails = env.ADMIN_EMAILS.split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

export const connectorOwners = env.CONNECTOR_OWNER_EMAILS.split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
