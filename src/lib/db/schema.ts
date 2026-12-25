import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { ulid } from "ulid";
import type { AdapterAccountType } from "next-auth/adapters";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => ulid());

const createdAt = () =>
  timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow();

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const userRole = pgEnum("user_role", ["customer", "partner", "admin"]);
// "stripe" is the card rail (currently paused); the rest are manual rails the
// admin confirms by hand after the buyer pays from their own app.
export const paymentMethod = pgEnum("payment_method", [
  "stripe",
  "zelle",
  "paypal",
  "venmo",
  "cashapp",
  // Card checkout through Blitz; confirmed automatically, never by hand.
  "blitz",
]);
export const paymentStatus = pgEnum("payment_status", [
  "pending",
  "paid",
  "refunded",
  "cancelled",
]);
export const fulfillmentStatus = pgEnum("fulfillment_status", [
  "sourcing",
  "credentials_ready",
  "delivered",
]);
export const orderSource = pgEnum("order_source", [
  "retail",
  "partner",
  "referral",
]);
export const deliverableStatus = pgEnum("deliverable_status", [
  "pending",
  "ready",
  "delivered",
  "replaced",
]);
export const partnerStatus = pgEnum("partner_status", [
  "approved",
  "suspended",
]);
// "accrued" is the legacy name for a not-yet-approved commission (treat as
// pending). Affiliate commissions now move pending -> approved -> paid, or to
// reversed on a refund/chargeback.
export const commissionStatus = pgEnum("commission_status", [
  "accrued",
  "paid",
  "pending",
  "approved",
  "reversed",
]);
export const affiliateStatus = pgEnum("affiliate_status", [
  "active",
  "suspended",
  "deactivated",
]);
export const applicationStatus = pgEnum("application_status", [
  "new",
  "in_review",
  "approved",
  "rejected",
]);
export const inquiryStatus = pgEnum("inquiry_status", [
  "new",
  "contacted",
  "converted",
  "closed",
]);
export const claimStatus = pgEnum("claim_status", [
  "open",
  "in_review",
  "replaced",
  "refunded",
  "denied",
]);
export const stockLevel = pgEnum("stock_level", [
  "high",
  "low",
  "extremely_low",
]);
// Review state of a supplier-loaded stock account. Only "approved" counts as
// available stock. Rows that existed before review was added default to
// "legacy_unverified" and must be reviewed before they count.
export const stockReviewStatus = pgEnum("stock_review_status", [
  "legacy_unverified",
  "pending",
  "approved",
  "rejected",
]);
export const submissionStatus = pgEnum("submission_status", [
  "new",
  "approved",
  "rejected",
]);

// ---------------------------------------------------------------------------
// Users + Auth.js adapter tables
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: id(),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", {
    withTimezone: true,
    mode: "date",
  }),
  image: text("image"),
  // Optional scrypt hash for email+password login (admins). Magic-link users
  // have this null and sign in without a password.
  passwordHash: text("password_hash"),
  role: userRole("role").notNull().default("customer"),
  createdAt: createdAt(),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccountType>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------------------------------------------------------------------------
// Catalog + suppliers
// ---------------------------------------------------------------------------

export const products = pgTable("products", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  tierLabel: text("tier_label").notNull(),
  followerMin: integer("follower_min").notNull(),
  description: text("description").notNull().default(""),
  retailPriceCents: integer("retail_price_cents").notNull(),
  // Cost basis paid to the supplier per account. Drives margin in reporting;
  // a per-deliverable cost can still override it for a specific order.
  costCents: integer("cost_cents").notNull().default(18000),
  // Strikethrough "was $X" anchor price; null hides it.
  compareAtPriceCents: integer("compare_at_price_cents"),
  // Scarcity signal shown on the product page; manually curated, not live inventory.
  stockLabel: stockLevel("stock_label").notNull().default("high"),
  // Primary card image for carousels/catalog; product_images holds the gallery.
  screenshotUrl: text("screenshot_url"),
  featured: boolean("featured").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  // Mirrors this product in Stripe. A new Price is created (Prices are
  // immutable in Stripe) and set as the product's default_price whenever
  // retailPriceCents changes; stripeProductId stays stable across price edits.
  stripeProductId: text("stripe_product_id"),
  stripePriceId: text("stripe_price_id"),
  createdAt: createdAt(),
});

export const productImages = pgTable(
  "product_images",
  {
    id: id(),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("product_images_product_idx").on(t.productId)],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: id(),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    // Added to the resolved unit price when selected; can be 0.
    priceDeltaCents: integer("price_delta_cents").notNull().default(0),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("product_variants_product_idx").on(t.productId)],
);

export const suppliers = pgTable("suppliers", {
  id: id(),
  name: text("name").notNull(),
  contactHandle: text("contact_handle"),
  defaultCostCents: integer("default_cost_cents"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  // Lets this supplier open their private "add accounts" page without an
  // admin login; null until an access link is generated for them.
  accessToken: text("access_token")
    .unique()
    .$defaultFn(() => randomBytes(20).toString("hex")),
  createdAt: createdAt(),
});

// Accounts a supplier has loaded in, waiting to be handed to a buyer. One row
// per account; `usedByDeliverableId` is set once it's assigned to an order.
export const stockAccounts = pgTable(
  "stock_accounts",
  {
    id: id(),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    ciphertext: bytea("ciphertext").notNull(),
    iv: bytea("iv").notNull(),
    authTag: bytea("auth_tag").notNull(),
    keyVersion: integer("key_version").notNull().default(1),
    // last 4 chars of the login identifier, for admin UI display without decryption
    fingerprint: text("fingerprint"),
    used: boolean("used").notNull().default(false),
    usedByDeliverableId: text("used_by_deliverable_id").references(
      () => deliverables.id,
    ),
    // --- Review (release 1 of Inventory and Suppliers) ---
    reviewStatus: stockReviewStatus("review_status")
      .notNull()
      .default("legacy_unverified"),
    // "email" | "phone": which contact the student signs in with.
    contactKind: text("contact_kind"),
    // "code_link" | "mailbox_password": how the verification code is reached.
    codeMethod: text("code_method"),
    // Keyed HMACs of the normalized username / contact, for duplicate checks
    // without decrypting. Never the values themselves.
    usernameHash: text("username_hash"),
    contactHash: text("contact_hash"),
    batchId: text("batch_id"),
    // Set when a submission partly matches an existing account (same
    // username or same email/phone, not both). Reason is admin-only.
    flagged: boolean("flagged").notNull().default(false),
    flagReason: text("flag_reason"),
    mailboxConfirmed: boolean("mailbox_confirmed").notNull().default(false),
    checkAccessVerified: boolean("check_access_verified").notNull().default(false),
    checkShopEligible: boolean("check_shop_eligible").notNull().default(false),
    checkInboxPrivacy: boolean("check_inbox_privacy").notNull().default(false),
    checkDevice: boolean("check_device").notNull().default(false),
    reviewedByUserId: text("reviewed_by_user_id").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    // Internal only, never shown to the supplier.
    rejectionReason: text("rejection_reason"),
    // What this one account actually cost (release 2). Null falls back to
    // the supplier's default cost when it is assigned to an order.
    unitCostCents: integer("unit_cost_cents"),
    // Purchasing: the supplier delivery (receipt) this account arrived in.
    // Null for accounts loaded outside a purchase order.
    purchaseReceiptId: text("purchase_receipt_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_accounts_product_idx").on(t.productId, t.used),
    index("stock_accounts_receipt_idx").on(t.purchaseReceiptId),
    index("stock_accounts_supplier_idx").on(t.supplierId),
    index("stock_accounts_review_idx").on(t.reviewStatus, t.used),
    index("stock_accounts_username_hash_idx").on(t.usernameHash),
    index("stock_accounts_contact_hash_idx").on(t.contactHash),
    // Same username AND same email/phone can only be loaded once, even under
    // two submissions racing each other.
    uniqueIndex("stock_accounts_identity_uq").on(t.usernameHash, t.contactHash),
  ],
);

// ---------------------------------------------------------------------------
// Partners
// ---------------------------------------------------------------------------

export const partners = pgTable("partners", {
  id: id(),
  // Null for a name-only partner an admin created without a contact email: a
  // wholesale organization with no login, no portal and no referral access.
  // A verified contact can be linked later (src/lib/partners/create.ts).
  userId: text("user_id")
    .unique()
    .references(() => users.id),
  businessName: text("business_name").notNull(),
  status: partnerStatus("status").notNull().default("approved"),
  // referral commission on orders attributed to this partner; null = bulk-pricing-only partner
  commissionRateBps: integer("commission_rate_bps"),
  // Shareable referral code; students who enter it at checkout are attributed.
  referralCode: text("referral_code").unique(),
  notes: text("notes"),
  approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
  // Partner portal pilot switch, set by an admin. Null = this organization's
  // members cannot sign in to the portal even when PARTNER_PORTAL is on.
  portalEnabledAt: timestamp("portal_enabled_at", { withTimezone: true, mode: "date" }),
  // Partner portal co-branding, set by an admin: { displayName?, accent? }.
  // Accent is one of a fixed list of preset names (src/lib/portal/brand.ts).
  portalBrand: jsonb("portal_brand"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Partner portal: members, sign-in codes, device sessions, audit
// ---------------------------------------------------------------------------
//
// A portal member is a person an admin approved for one partner organization.
// Members are their own identity, separate from `users` and Auth.js, so no
// admin, customer or shared partner password session can ever open the
// portal, and the portal session can never open anything else.

export const partnerMembers = pgTable(
  "partner_members",
  {
    id: id(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    // Lowercased and trimmed. One active membership per email, across all
    // organizations (partial unique index below).
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    // One permission set for now ("member"); named roles can be added later.
    role: text("role").notNull().default("member"),
    status: text("status").notNull().default("active"),
    addedByUserId: text("added_by_user_id").references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    removedByUserId: text("removed_by_user_id").references(() => users.id),
    removedAt: timestamp("removed_at", { withTimezone: true, mode: "date" }),
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    index("partner_members_partner_idx").on(t.partnerId, t.status),
    uniqueIndex("partner_members_active_email_unique")
      .on(t.email)
      .where(sql`${t.status} = 'active'`),
    check("partner_members_status_check", sql`${t.status} in ('active', 'removed')`),
    check("partner_members_role_check", sql`${t.role} in ('member')`),
  ],
);

// One-time sign-in codes. Only a keyed hash of the code is stored.
export const portalSignInCodes = pgTable(
  "portal_sign_in_codes",
  {
    id: id(),
    memberId: text("member_id")
      .notNull()
      .references(() => partnerMembers.id),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("portal_codes_member_idx").on(t.memberId, t.createdAt)],
);

// Portal device sessions. The cookie holds a random token; only its SHA-256
// is stored. Revoked or expired rows are kept for the audit trail.
export const portalSessions = pgTable(
  "portal_sessions",
  {
    id: id(),
    memberId: text("member_id")
      .notNull()
      .references(() => partnerMembers.id),
    tokenHash: text("token_hash").notNull().unique(),
    // Coarse browser and system name ("Safari on iPhone"), never the raw agent.
    deviceLabel: text("device_label").notNull(),
    trusted: boolean("trusted").notNull().default(false),
    method: text("method").notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    revokedReason: text("revoked_reason"),
  },
  (t) => [index("portal_sessions_member_idx").on(t.memberId)],
);

// Actor-level audit for everything the portal and its admin controls do.
// Append only: a database trigger refuses UPDATE and DELETE (migration 0028).
// Metadata never holds emails, codes, tokens or credentials.
export const portalAuditEvents = pgTable(
  "portal_audit_events",
  {
    id: id(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    actorKind: text("actor_kind").notNull(),
    actorMemberId: text("actor_member_id").references(() => partnerMembers.id),
    actorUserId: text("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadata: jsonb("metadata"),
    createdAt: createdAt(),
  },
  (t) => [
    index("portal_audit_partner_idx").on(t.partnerId, t.createdAt),
    check("portal_audit_actor_check", sql`${t.actorKind} in ('member', 'admin', 'system')`),
  ],
);

// What a partner organization records about one unit it bought: its own
// student reference, notes and the day it handed the unit on. Written only by
// that organization's members through the portal. Never holds a credential.
// The owner's handover (account_slots.delivered_at) stays the received date.
export const portalUnitNotes = pgTable(
  "portal_unit_notes",
  {
    slotId: text("slot_id")
      .primaryKey()
      .references(() => accountSlots.id, { onDelete: "cascade" }),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    studentRef: text("student_ref"),
    notes: text("notes"),
    distributedAt: timestamp("distributed_at", { withTimezone: true, mode: "date" }),
    updatedByMemberId: text("updated_by_member_id").references(() => partnerMembers.id),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("portal_unit_notes_partner_idx").on(t.partnerId)],
);

// Self-serve affiliates: anyone can sign up, get a code, earn commission on
// referred purchases. Distinct from application-gated partners (wholesale).
export const affiliates = pgTable("affiliates", {
  id: id(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  code: text("code").notNull().unique(),
  // Legacy percentage rate. Affiliate commission is now a flat amount per
  // account sold (AFFILIATE_COMMISSION_PER_ACCOUNT_CENTS); kept for history.
  commissionRateBps: integer("commission_rate_bps").notNull().default(1000),
  // Public handle the affiliate picks at signup (lowercase, unique). Null for
  // affiliates who joined before /affiliates existed until they complete it.
  username: text("username").unique(),
  // Where the owner sends payouts, e.g. method "paypal" + handle "@name".
  payoutMethod: text("payout_method"),
  payoutHandle: text("payout_handle"),
  status: affiliateStatus("status").notNull().default("active"),
  weeklyLiveHoursGoal: integer("weekly_live_hours_goal").notNull().default(10),
  weeklyLiveSessionsGoal: integer("weekly_live_sessions_goal").notNull().default(5),
  createdAt: createdAt(),
});

export const affiliateCommissions = pgTable(
  "affiliate_commissions",
  {
    id: id(),
    affiliateId: text("affiliate_id")
      .notNull()
      .references(() => affiliates.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    amountCents: integer("amount_cents").notNull(),
    status: commissionStatus("status").notNull().default("pending"),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
    paidAt: timestamp("paid_at", { withTimezone: true, mode: "date" }),
    reversedAt: timestamp("reversed_at", { withTimezone: true, mode: "date" }),
    reversalReason: text("reversal_reason"),
    createdAt: createdAt(),
  },
  (t) => [index("aff_comm_affiliate_idx").on(t.affiliateId, t.status)],
);

/**
 * A LIVE stream an affiliate reports. Times are the affiliate's local wall
 * clock ("HH:MM"); `durationMinutes` is computed server-side (an end time
 * earlier than the start means the stream crossed midnight).
 */
export const affiliateLiveSessions = pgTable(
  "affiliate_live_sessions",
  {
    id: id(),
    affiliateId: text("affiliate_id")
      .notNull()
      .references(() => affiliates.id, { onDelete: "cascade" }),
    sessionDate: date("session_date", { mode: "string" }).notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    incomingDms: integer("incoming_dms").notNull().default(0),
    qualifiedLeads: integer("qualified_leads").notNull().default(0),
    commonQuestions: text("common_questions"),
    technicalIssues: text("technical_issues"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [index("aff_live_affiliate_date_idx").on(t.affiliateId, t.sessionDate)],
);

export const partnerPricingRules = pgTable(
  "partner_pricing_rules",
  {
    id: id(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    minQty: integer("min_qty").notNull().default(1),
    unitPriceCents: integer("unit_price_cents").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("pricing_rule_unique").on(t.partnerId, t.productId, t.minQty),
  ],
);

// ---------------------------------------------------------------------------
// Orders + fulfillment
// ---------------------------------------------------------------------------

export const orders = pgTable(
  "orders",
  {
    id: id(),
    orderCode: text("order_code").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    partnerId: text("partner_id").references(() => partners.id),
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    quantity: integer("quantity").notNull().default(1),
    unitPriceCents: integer("unit_price_cents").notNull(),
    // Chosen variant (e.g. "Enable TikTok Shop"); label snapshotted for history.
    variantId: text("variant_id"),
    variantLabel: text("variant_label"),
    // One-time email-capture discount applied at checkout.
    discountCode: text("discount_code"),
    discountCents: integer("discount_cents").notNull().default(0),
    // Affiliate attribution (self-serve referral code entered at checkout).
    affiliateId: text("affiliate_id"),
    referralCode: text("referral_code"),
    totalCents: integer("total_cents").notNull(),
    paymentMethod: paymentMethod("payment_method").notNull(),
    paymentStatus: paymentStatus("payment_status").notNull().default("pending"),
    fulfillmentStatus: fulfillmentStatus("fulfillment_status")
      .notNull()
      .default("sourcing"),
    stripeCheckoutSessionId: text("stripe_checkout_session_id"),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    zelleReference: text("zelle_reference"),
    // The Blitz checkout made for this order. Payment is proven only by
    // Blitz's status endpoint for this exact id.
    blitzOrderId: text("blitz_order_id").unique(),
    source: orderSource("source").notNull().default("retail"),
    adminNotes: text("admin_notes"),
    // The delivery estimate shown when the order was placed. Empty on older orders.
    etaMinDays: integer("eta_min_days"),
    etaMaxDays: integer("eta_max_days"),
    // The promise in hours, for orders placed since it is given in hours. Empty on orders promised in days.
    etaHours: integer("eta_hours"),
    paidAt: timestamp("paid_at", { withTimezone: true, mode: "date" }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("orders_user_idx").on(t.userId),
    index("orders_payment_idx").on(t.paymentStatus, t.paymentMethod),
    index("orders_partner_idx").on(t.partnerId),
  ],
);

export const deliverables = pgTable(
  "deliverables",
  {
    id: id(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    supplierId: text("supplier_id").references(() => suppliers.id),
    costCents: integer("cost_cents"),
    status: deliverableStatus("status").notNull().default("pending"),
    deliveredAt: timestamp("delivered_at", {
      withTimezone: true,
      mode: "date",
    }),
    replacesDeliverableId: text("replaces_deliverable_id"),
    createdAt: createdAt(),
  },
  (t) => [index("deliverables_order_idx").on(t.orderId)],
);

export const credentials = pgTable("credentials", {
  id: id(),
  deliverableId: text("deliverable_id")
    .notNull()
    .unique()
    .references(() => deliverables.id, { onDelete: "cascade" }),
  ciphertext: bytea("ciphertext").notNull(),
  iv: bytea("iv").notNull(),
  authTag: bytea("auth_tag").notNull(),
  keyVersion: integer("key_version").notNull().default(1),
  // last 4 chars of the login identifier, for admin UI display without decryption
  fingerprint: text("fingerprint"),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id),
  firstRevealedAt: timestamp("first_revealed_at", {
    withTimezone: true,
    mode: "date",
  }),
  revealCount: integer("reveal_count").notNull().default(0),
  revealLocked: boolean("reveal_locked").notNull().default(false),
  revoked: boolean("revoked").notNull().default(false),
  createdAt: createdAt(),
});

export const payments = pgTable("payments", {
  id: id(),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id),
  method: paymentMethod("method").notNull(),
  amountCents: integer("amount_cents").notNull(),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  zelleReference: text("zelle_reference"),
  confirmedBy: text("confirmed_by").references(() => users.id),
  confirmedAt: timestamp("confirmed_at", {
    withTimezone: true,
    mode: "date",
  }).defaultNow(),
});

export const commissions = pgTable(
  "commissions",
  {
    id: id(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    orderId: text("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    amountCents: integer("amount_cents").notNull(),
    status: commissionStatus("status").notNull().default("accrued"),
    paidAt: timestamp("paid_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("commissions_partner_idx").on(t.partnerId, t.status)],
);

// ---------------------------------------------------------------------------
// Inbound queues
// ---------------------------------------------------------------------------

export const partnerApplications = pgTable("partner_applications", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  tiktokHandle: text("tiktok_handle").notNull(),
  otherSocials: text("other_socials"),
  estWeeklyVolume: text("est_weekly_volume"),
  message: text("message"),
  status: applicationStatus("status").notNull().default("new"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
  createdAt: createdAt(),
});

export const bulkInquiries = pgTable("bulk_inquiries", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  company: text("company"),
  quantityInterest: text("quantity_interest"),
  message: text("message"),
  status: inquiryStatus("status").notNull().default("new"),
  createdAt: createdAt(),
  // Set aside as a test or spam: out of the open list and every count, never deleted.
  archivedAt: timestamp("archived_at", { withTimezone: true, mode: "date" }),
  archiveNote: text("archive_note"),
});

export const warrantyClaims = pgTable("warranty_claims", {
  id: id(),
  deliverableId: text("deliverable_id")
    .notNull()
    .references(() => deliverables.id),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  reason: text("reason").notNull(),
  status: claimStatus("status").notNull().default("open"),
  resolutionNotes: text("resolution_notes"),
  replacementDeliverableId: text("replacement_deliverable_id"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Content + operational
// ---------------------------------------------------------------------------

export const testimonials = pgTable("testimonials", {
  id: id(),
  authorName: text("author_name").notNull(),
  authorHandle: text("author_handle"),
  headline: text("headline"),
  content: text("content").notNull(),
  rating: integer("rating").notNull().default(5),
  source: text("source"),
  imageUrl: text("image_url"),
  featured: boolean("featured").notNull().default(false),
  published: boolean("published").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
});

// Post-delivery testimonial requests + admin review queue. Approving copies
// into `testimonials` (published).
export const testimonialSubmissions = pgTable("testimonial_submissions", {
  id: id(),
  authorName: text("author_name").notNull(),
  authorHandle: text("author_handle"),
  headline: text("headline"),
  content: text("content").notNull(),
  rating: integer("rating").notNull().default(5),
  orderCode: text("order_code"),
  status: submissionStatus("status").notNull().default("new"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
  createdAt: createdAt(),
});

// Email-capture popup leads + their one-time discount codes.
export const emailCaptures = pgTable("email_captures", {
  id: id(),
  email: text("email").notNull(),
  discountCode: text("discount_code").notNull().unique(),
  discountAmountCents: integer("discount_amount_cents").notNull().default(1000),
  redeemedAt: timestamp("redeemed_at", { withTimezone: true, mode: "date" }),
  source: text("source").notNull().default("popup"),
  createdAt: createdAt(),
});

// Off-site bulk orders the owner supplies directly to coaches. Nothing
// flows through checkout for these, so the owner types in the revenue,
// profit, and account count by hand and the Overview folds them into its
// revenue/profit numbers alongside paid orders.
export const bulkSales = pgTable(
  "bulk_sales",
  {
    id: id(),
    coachName: text("coach_name").notNull(),
    accounts: integer("accounts").notNull(),
    revenueCents: integer("revenue_cents").notNull(),
    profitCents: integer("profit_cents").notNull(),
    // Day the sale happened (local midnight); drives the Overview's range
    // filter the same way `orders.paidAt` does.
    soldAt: timestamp("sold_at", { withTimezone: true, mode: "date" }).notNull(),
    notes: text("notes"),
    createdBy: text("created_by").references(() => users.id),
    // Null for a bulk order typed in by hand, which counts in the totals as
    // it always has. A bulk order made from a wholesale payment link carries
    // unpaid | paid | expired | cancelled | payment_review, and only "paid"
    // counts toward revenue, profit and sales.
    paymentStatus: text("payment_status"),
    createdAt: createdAt(),
  },
  (t) => [
    index("bulk_sales_sold_at_idx").on(t.soldAt),
    check(
      "bulk_sales_payment_status_ck",
      sql`${t.paymentStatus} is null or ${t.paymentStatus} in ('unpaid', 'paid', 'expired', 'cancelled', 'payment_review')`,
    ),
  ],
);

/**
 * The wholesale payment link behind a bulk order: who it is for, the locked
 * quantity and unit price, and where the payment stands. One row per bulk
 * order, kept apart from `bulk_sales` so nothing that lists bulk orders ever
 * picks up the private link or the buyer's email by accident.
 */
export const bulkPaymentLinks = pgTable(
  "bulk_payment_links",
  {
    bulkSaleId: text("bulk_sale_id")
      .primaryKey()
      .references(() => bulkSales.id),
    // "WS-XXXXXXXX": our reference for this order at the card processor.
    orderCode: text("order_code").notNull().unique(),
    // The secret part of the private payment page address.
    token: text("token").notNull().unique(),
    // Sent by the admin form so a double submit makes one order.
    requestKey: text("request_key").unique(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    quantity: integer("quantity").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    totalCents: integer("total_cents").notNull(),
    buyerEmail: text("buyer_email"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true, mode: "date" }),
    // The card processor's order id that settled this order.
    providerReference: text("provider_reference"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    // amount_mismatch | currency_mismatch | currency_missing | paid_after_expiry |
    // paid_after_cancel | duplicate_payment
    reviewReason: text("review_reason"),
    reviewOpenedAt: timestamp("review_opened_at", { withTimezone: true, mode: "date" }),
    reviewResolvedAt: timestamp("review_resolved_at", { withTimezone: true, mode: "date" }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true, mode: "date" }),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("bulk_payment_links_partner_idx").on(t.partnerId),
    check("bulk_payment_links_qty_ck", sql`${t.quantity} > 0`),
    check("bulk_payment_links_price_ck", sql`${t.unitPriceCents} > 0`),
    check("bulk_payment_links_total_ck", sql`${t.totalCents} = ${t.quantity} * ${t.unitPriceCents}`),
    check("bulk_payment_links_currency_ck", sql`${t.currency} = 'USD'`),
  ],
);

/**
 * Every card checkout opened at the processor for a wholesale order. Rows
 * are never overwritten: if the processor hands back a second checkout (for
 * example after it refuses one card processor), both stay on file and both
 * are checked, so money paid on either one is always seen.
 */
export const bulkPaymentAttempts = pgTable(
  "bulk_payment_attempts",
  {
    id: id(),
    bulkSaleId: text("bulk_sale_id")
      .notNull()
      .references(() => bulkSales.id),
    blitzOrderId: text("blitz_order_id").notNull().unique(),
    processor: text("processor").notNull(), // STRIPE | PAYPAL
    idempotencyKey: text("idempotency_key").notNull(),
    checkoutUrl: text("checkout_url").notNull(),
    lastStatus: text("last_status"),
    // Null while open. "settled" once it paid the order, "review" once a
    // payment on it was sent to review. A decided attempt is not acted on again.
    outcome: text("outcome"),
    createdAt: createdAt(),
  },
  (t) => [index("bulk_payment_attempts_sale_idx").on(t.bulkSaleId)],
);

/**
 * The ledger for wholesale orders, never edited or deleted: link created,
 * paid, sent to review, expired, cancelled, and each unit recorded as
 * delivered before payment. A bulk order can have one "paid" event only,
 * which the database itself enforces.
 */
export const bulkPaymentEvents = pgTable(
  "bulk_payment_events",
  {
    id: id(),
    bulkSaleId: text("bulk_sale_id")
      .notNull()
      .references(() => bulkSales.id),
    type: text("type").notNull(),
    amountCents: integer("amount_cents"),
    providerReference: text("provider_reference"),
    detail: jsonb("detail"),
    actorUserId: text("actor_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("bulk_payment_events_sale_idx").on(t.bulkSaleId),
    uniqueIndex("bulk_payment_events_paid_uq").on(t.bulkSaleId).where(sql`${t.type} = 'paid'`),
  ],
);

/**
 * One-off orders the owner sold by hand, outside of checkout. Simpler than a
 * bulk order: just who bought it, the day, and what they paid. `profitCents`
 * is optional at entry (stored as 0 when left blank) so the owner can log the
 * sale in seconds and still have the Overview fold the amount into revenue.
 */
export const manualOrders = pgTable(
  "manual_orders",
  {
    id: id(),
    customerName: text("customer_name").notNull(),
    amountCents: integer("amount_cents").notNull(),
    profitCents: integer("profit_cents").notNull().default(0),
    // True when the owner typed a profit (even $0), false when left blank.
    // Null on entries from before this was recorded: there, 0 means blank.
    profitEntered: boolean("profit_entered"),
    // How many accounts were sold. Null when it was never recorded.
    accounts: integer("accounts"),
    // Supplier the owner expects to use, for the cost estimate only. The
    // actual supplier and cost come from the stock assigned to the order.
    supplierId: text("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    // Day of the sale (stored as UTC midday); drives the Overview's range
    // filter the same way `bulkSales.soldAt` does.
    soldAt: timestamp("sold_at", { withTimezone: true, mode: "date" }).notNull(),
    notes: text("notes"),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("manual_orders_sold_at_idx").on(t.soldAt)],
);

/**
 * Tracked links the owner makes in admin, one per LIVE, post or campaign.
 * The tag is made by the system and holds nothing personal; the label is the
 * owner's own note and never leaves admin. Links are switched off, never deleted.
 */
export const sourceTags = pgTable(
  "source_tags",
  {
    tag: text("tag").primaryKey(),
    label: text("label").notNull(),
    channel: text("channel").notNull(),
    platform: text("platform"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check("source_tags_channel_ck", sql`${t.channel} in ('live', 'post', 'outreach', 'referral', 'other')`),
    check("source_tags_platform_ck", sql`${t.platform} is null or ${t.platform} in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other')`),
  ],
);

/**
 * Where one sale came from. Reporting only: nothing that decides price,
 * credit or commission ever reads it. One row per sale, on exactly one of
 * the three sale tables. A sale from before this existed has no row and is
 * reported as "not recorded", never guessed. The last touch is the one
 * counted; the first is kept beside it.
 */
export const saleSources = pgTable(
  "sale_sources",
  {
    id: id(),
    orderId: text("order_id")
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    // Bulk orders by hand, payment links and portal orders all live in bulk_sales.
    bulkSaleId: text("bulk_sale_id")
      .unique()
      .references(() => bulkSales.id, { onDelete: "cascade" }),
    manualOrderId: text("manual_order_id")
      .unique()
      .references(() => manualOrders.id, { onDelete: "cascade" }),
    lastChannel: text("last_channel").notNull().default("unknown"),
    lastPlatform: text("last_platform"),
    lastTag: text("last_tag").references(() => sourceTags.tag),
    // Null when the owner chose the source: the moment itself isn't known.
    lastAt: timestamp("last_at", { withTimezone: true, mode: "date" }),
    // Null when no first touch is known.
    firstChannel: text("first_channel"),
    firstPlatform: text("first_platform"),
    firstTag: text("first_tag").references(() => sourceTags.tag),
    firstAt: timestamp("first_at", { withTimezone: true, mode: "date" }),
    // How the last touch is known.
    knownBy: text("known_by").notNull().default("unknown"),
    // The buyer's own answer at checkout, word for word from a fixed list. Kept
    // beside the source, and never changed when the owner corrects the source.
    heardFrom: text("heard_from"),
    // Filled only when a site order is moved to bulk: the order they are
    // normally read from is gone after that.
    movedPaymentMethod: paymentMethod("moved_payment_method"),
    movedBuyerUserId: text("moved_buyer_user_id").references(() => users.id, { onDelete: "set null" }),
    setBy: text("set_by").references(() => users.id),
    setAt: timestamp("set_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    check("sale_sources_one_sale_ck", sql`num_nonnulls(${t.orderId}, ${t.bulkSaleId}, ${t.manualOrderId}) = 1`),
    check("sale_sources_last_channel_ck", sql`${t.lastChannel} in ('live', 'post', 'outreach', 'website', 'referral', 'wholesale', 'other', 'unknown')`),
    check("sale_sources_first_channel_ck", sql`${t.firstChannel} is null or ${t.firstChannel} in ('live', 'post', 'outreach', 'website', 'referral', 'wholesale', 'other', 'unknown')`),
    check("sale_sources_last_platform_ck", sql`${t.lastPlatform} is null or ${t.lastPlatform} in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other')`),
    check("sale_sources_first_platform_ck", sql`${t.firstPlatform} is null or ${t.firstPlatform} in ('tiktok', 'instagram', 'youtube', 'x', 'discord', 'imessage', 'whatsapp', 'website', 'other')`),
    check("sale_sources_heard_from_ck", sql`${t.heardFrom} is null or ${t.heardFrom} in ('tiktok_live', 'tiktok_video', 'instagram', 'message', 'friend', 'other')`),
    check("sale_sources_known_by_ck", sql`${t.knownBy} in ('tracked_link', 'buyer_said', 'owner_chose', 'shop_record', 'unknown')`),
  ],
);

/**
 * One import of the owner's old delivery sheet into the archive below. It
 * stays after an undo, so what happened is always on record. Holds counts and
 * hashes only, never a cell of the sheet.
 */
export const historicalImports = pgTable(
  "historical_imports",
  {
    id: id(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    contentHash: text("content_hash").notNull(),
    tabHashes: jsonb("tab_hashes").$type<string[]>().notNull(),
    rowCount: integer("row_count").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    undoneBy: text("undone_by").references(() => users.id),
    undoneAt: timestamp("undone_at", { withTimezone: true, mode: "date" }),
  },
  // The same content can only be in the archive once at a time.
  (t) => [uniqueIndex("historical_imports_content_uq").on(t.contentHash).where(sql`${t.undoneAt} is null`)],
);

/**
 * The historical delivery archive: one row per line of the owner's old sheet,
 * for reference only. It points to a partner and to nothing else, on purpose:
 * no order, unit, stock account, student, price or warranty rule, and no
 * figure anywhere reads it. The *_text columns are the sheet, word for word;
 * empty means unknown. `added_day` is the day the line was written, not proof
 * that anyone received an account. Only src/lib/historical/archive.ts uses it.
 */
export const historicalDeliveries = pgTable(
  "historical_deliveries",
  {
    id: id(),
    importId: text("import_id")
      .notNull()
      .references(() => historicalImports.id),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    sourceTab: text("source_tab").notNull(),
    sourceRow: integer("source_row").notNull(),
    addedText: text("added_text").notNull(),
    addedDay: date("added_day", { mode: "string" }).notNull(),
    statusText: text("status_text").notNull(),
    status: text("status").notNull(),
    warrantyText: text("warranty_text").notNull(),
    // Empty until the date is clear, or the owner confirmed its year.
    warrantyDay: date("warranty_day", { mode: "string" }),
    warrantyState: text("warranty_state").notNull(),
    // The date that would follow from the owner's yes.
    warrantyReading: date("warranty_reading", { mode: "string" }),
    confirmedBy: text("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }),
    clientText: text("client_text").notNull(),
    byText: text("by_text").notNull(),
  },
  (t) => [
    uniqueIndex("historical_deliveries_source_uq").on(t.partnerId, t.sourceTab, t.sourceRow),
    index("historical_deliveries_import_idx").on(t.importId),
    check("historical_deliveries_status_ck", sql`${t.status} in ('delivered', 'replaced', 'returned', 'refunded', 'pending', 'unknown')`),
    check("historical_deliveries_warranty_ck", sql`case ${t.warrantyState}
      when 'empty' then ${t.warrantyDay} is null and ${t.warrantyReading} is null
      when 'unclear' then ${t.warrantyDay} is null and ${t.warrantyReading} is null
      when 'read' then ${t.warrantyDay} is not null and ${t.warrantyReading} is null
      when 'needs_confirmation' then ${t.warrantyDay} is null and ${t.warrantyReading} is not null
      when 'confirmed' then ${t.warrantyDay} is not null and ${t.warrantyDay} = ${t.warrantyReading} and ${t.confirmedBy} is not null and ${t.confirmedAt} is not null
      else false end`),
  ],
);

/**
 * Banned accounts the owner had to replace, logged as a cost so profit stays
 * accurate. Older entries were a flat $180 per account; since release 2 each
 * entry is one replacement account at its actual stock cost (`slotId` set).
 * `costCents` is a snapshot, so nothing later rewrites history. Filtered on `replacedAt` by the
 * Overview's date range, the same way sales are.
 */
export const replacements = pgTable(
  "replacements",
  {
    id: id(),
    accounts: integer("accounts").notNull(),
    costCents: integer("cost_cents").notNull(),
    replacedAt: timestamp("replaced_at", { withTimezone: true, mode: "date" }).notNull(),
    notes: text("notes"),
    createdBy: text("created_by").references(() => users.id),
    // --- Release 2: replacements recorded from inventory ---
    // The replacement account slot this charge is for. One charge per slot,
    // whichever path (claim or Overview) recorded it. Null on older entries,
    // which keep their stored cost.
    slotId: text("slot_id"),
    stockAccountId: text("stock_account_id"),
    // Set when the owner has looked at an older entry flagged as a possible
    // double count with a claim replacement. Never changes the cost.
    dupReviewedAt: timestamp("dup_reviewed_at", { withTimezone: true, mode: "date" }),
    dupReviewedBy: text("dup_reviewed_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("replacements_replaced_at_idx").on(t.replacedAt),
    uniqueIndex("replacements_slot_uq").on(t.slotId),
  ],
);

/**
 * One row per account on an order (release 2 of Inventory and Suppliers).
 * Site orders get one per deliverable, made the first time an account is
 * assigned or replaced. Manual and bulk orders, which are totals only, get
 * theirs when the owner sets them up. A stock account sits in at most one
 * slot, and a slot has at most one replacement.
 */
export const accountSlots = pgTable(
  "account_slots",
  {
    id: id(),
    // "retail" | "manual" | "bulk"
    kind: text("kind").notNull(),
    deliverableId: text("deliverable_id").references(() => deliverables.id, { onDelete: "cascade" }),
    manualOrderId: text("manual_order_id").references(() => manualOrders.id, { onDelete: "cascade" }),
    bulkSaleId: text("bulk_sale_id").references(() => bulkSales.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(1),
    // Who received it (a student, for bulk orders). Free text.
    recipient: text("recipient"),
    stockAccountId: text("stock_account_id").references(() => stockAccounts.id),
    supplierId: text("supplier_id").references(() => suppliers.id),
    unitCostCents: integer("unit_cost_cents"),
    assignedAt: timestamp("assigned_at", { withTimezone: true, mode: "date" }),
    assignedBy: text("assigned_by").references(() => users.id),
    // Delivered to the recipient. Site orders keep this on the deliverable.
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
    replacesSlotId: text("replaces_slot_id"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("account_slots_deliverable_uq").on(t.deliverableId),
    uniqueIndex("account_slots_stock_uq").on(t.stockAccountId),
    uniqueIndex("account_slots_replaces_uq").on(t.replacesSlotId),
    uniqueIndex("account_slots_manual_pos_uq").on(t.manualOrderId, t.position),
    uniqueIndex("account_slots_bulk_pos_uq").on(t.bulkSaleId, t.position),
  ],
);

/**
 * Every assign and unassign of a stock account, never edited or deleted.
 * The idempotency key makes a retried or doubled request a no-op.
 */
export const stockAssignments = pgTable(
  "stock_assignments",
  {
    id: id(),
    slotId: text("slot_id").notNull(),
    stockAccountId: text("stock_account_id").notNull(),
    // "assign" | "unassign"
    action: text("action").notNull(),
    supplierId: text("supplier_id"),
    costCents: integer("cost_cents"),
    actorUserId: text("actor_user_id").references(() => users.id),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_assignments_slot_idx").on(t.slotId),
    index("stock_assignments_stock_idx").on(t.stockAccountId),
    uniqueIndex("stock_assignments_key_uq").on(t.idempotencyKey),
  ],
);

// ---------------------------------------------------------------------------
// Daily Operations — the owner's private daily workspace (tasks, a manual
// fulfillment tracker, and notes). All three are keyed on a plain `YYYY-MM-DD`
// day string (not a timestamp) so date comparisons are exact and timezone
// free. `op_fulfillment_status` is distinct from the order-pipeline's
// `fulfillment_status`; this tracker is a manual to-do list, not the automated
// delivery flow.
// ---------------------------------------------------------------------------
export const taskPriority = pgEnum("task_priority", ["low", "medium", "high"]);
export const opFulfillmentStatus = pgEnum("op_fulfillment_status", [
  "pending",
  "in_progress",
  "fulfilled",
]);

/** A to-do for one specific day. Tasks do not carry forward between days. */
export const dailyTasks = pgTable(
  "daily_tasks",
  {
    id: id(),
    opDate: date("op_date", { mode: "string" }).notNull(),
    description: text("description").notNull(),
    priority: taskPriority("priority"), // null = no priority set
    done: boolean("done").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("daily_tasks_op_date_idx").on(t.opDate)],
);

/**
 * A customer whose order still needs delivering, tracked by hand. `opDate` is
 * the day it was added; `fulfilledOn` is the day it was marked fulfilled (taken
 * from the date the owner was viewing, never wall-clock). An item is
 * "outstanding as of day D" when `op_date <= D and (fulfilled_on is null or
 * fulfilled_on > D)`, so a still-open item carries forward onto later days and
 * past days always show exactly what was open then.
 */
export const dailyFulfillments = pgTable(
  "daily_fulfillments",
  {
    id: id(),
    opDate: date("op_date", { mode: "string" }).notNull(),
    customerName: text("customer_name").notNull(),
    item: text("item").notNull(),
    quantity: integer("quantity"), // optional
    notes: text("notes"),
    status: opFulfillmentStatus("status").notNull().default("pending"),
    fulfilledOn: date("fulfilled_on", { mode: "string" }), // day completed
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("daily_fulfillments_op_date_idx").on(t.opDate),
    index("daily_fulfillments_fulfilled_on_idx").on(t.fulfilledOn),
  ],
);

/**
 * Free-form notes. One row per `note_key`: `general` is the always-visible
 * note that persists independent of the selected day, `day:YYYY-MM-DD` is the
 * optional note tied to a specific day. Upserted on `note_key`.
 */
export const dailyNotes = pgTable(
  "daily_notes",
  {
    id: id(),
    noteKey: text("note_key").notNull(),
    content: text("content").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedBy: text("updated_by").references(() => users.id),
  },
  (t) => [uniqueIndex("daily_notes_note_key_unique").on(t.noteKey)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    actorUserId: text("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadata: jsonb("metadata"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_entity_idx").on(t.entityType, t.entityId)],
);

// Binary image uploads (product gallery) served via /api/uploads/[id].
export const uploads = pgTable("uploads", {
  id: id(),
  data: bytea("data").notNull(),
  contentType: text("content_type").notNull(),
  createdBy: text("created_by").references(() => users.id),
  createdAt: createdAt(),
});

// Web push subscriptions (admin PWA). One row per device/browser the admin
// enabled notifications on; a single admin can have several (phone + desktop).
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

export const webhookEvents = pgTable("webhook_events", {
  id: id(),
  provider: text("provider").notNull(),
  externalEventId: text("external_event_id").notNull().unique(),
  type: text("type").notNull(),
  payload: jsonb("payload"),
  processedAt: timestamp("processed_at", {
    withTimezone: true,
    mode: "date",
  }).defaultNow(),
});

/**
 * On/off switch for the hand-issued promo codes in `src/lib/promo-codes.ts`.
 * The codes and amounts stay in code; a row here only records that one has
 * been switched. No row means the code is on.
 */
export const promoCodeSettings = pgTable("promo_code_settings", {
  code: text("code").primaryKey(),
  active: boolean("active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow(),
  /**
   * Set only for codes the owner created in admin: how much the code takes
   * off, in cents. Null for the built-in codes in `PROMO_CODES`, whose rows
   * only carry the on/off switch.
   */
  amountCents: integer("amount_cents"),
});

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

export const usersRelations = relations(users, ({ many, one }) => ({
  orders: many(orders),
  partner: one(partners, { fields: [users.id], references: [partners.userId] }),
  affiliate: one(affiliates, {
    fields: [users.id],
    references: [affiliates.userId],
  }),
}));

export const affiliatesRelations = relations(affiliates, ({ one, many }) => ({
  user: one(users, { fields: [affiliates.userId], references: [users.id] }),
  commissions: many(affiliateCommissions),
  liveSessions: many(affiliateLiveSessions),
}));

export const affiliateLiveSessionsRelations = relations(
  affiliateLiveSessions,
  ({ one }) => ({
    affiliate: one(affiliates, {
      fields: [affiliateLiveSessions.affiliateId],
      references: [affiliates.id],
    }),
  }),
);

export const affiliateCommissionsRelations = relations(
  affiliateCommissions,
  ({ one }) => ({
    affiliate: one(affiliates, {
      fields: [affiliateCommissions.affiliateId],
      references: [affiliates.id],
    }),
    order: one(orders, {
      fields: [affiliateCommissions.orderId],
      references: [orders.id],
    }),
  }),
);

export const productsRelations = relations(products, ({ many }) => ({
  orders: many(orders),
  images: many(productImages),
  variants: many(productVariants),
  stockAccounts: many(stockAccounts),
}));

export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, {
    fields: [productImages.productId],
    references: [products.id],
  }),
}));

export const productVariantsRelations = relations(
  productVariants,
  ({ one }) => ({
    product: one(products, {
      fields: [productVariants.productId],
      references: [products.id],
    }),
  }),
);

export const partnersRelations = relations(partners, ({ one, many }) => ({
  user: one(users, { fields: [partners.userId], references: [users.id] }),
  pricingRules: many(partnerPricingRules),
  commissions: many(commissions),
  orders: many(orders),
  members: many(partnerMembers),
}));

export const partnerMembersRelations = relations(partnerMembers, ({ one }) => ({
  partner: one(partners, { fields: [partnerMembers.partnerId], references: [partners.id] }),
}));

export const partnerPricingRulesRelations = relations(
  partnerPricingRules,
  ({ one }) => ({
    partner: one(partners, {
      fields: [partnerPricingRules.partnerId],
      references: [partners.id],
    }),
    product: one(products, {
      fields: [partnerPricingRules.productId],
      references: [products.id],
    }),
  }),
);

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  product: one(products, {
    fields: [orders.productId],
    references: [products.id],
  }),
  partner: one(partners, {
    fields: [orders.partnerId],
    references: [partners.id],
  }),
  deliverables: many(deliverables),
  payments: many(payments),
  commission: one(commissions, {
    fields: [orders.id],
    references: [commissions.orderId],
  }),
  claims: many(warrantyClaims),
}));

export const deliverablesRelations = relations(deliverables, ({ one }) => ({
  order: one(orders, {
    fields: [deliverables.orderId],
    references: [orders.id],
  }),
  supplier: one(suppliers, {
    fields: [deliverables.supplierId],
    references: [suppliers.id],
  }),
  credential: one(credentials, {
    fields: [deliverables.id],
    references: [credentials.deliverableId],
  }),
}));

export const credentialsRelations = relations(credentials, ({ one }) => ({
  deliverable: one(deliverables, {
    fields: [credentials.deliverableId],
    references: [deliverables.id],
  }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  order: one(orders, { fields: [payments.orderId], references: [orders.id] }),
}));

export const commissionsRelations = relations(commissions, ({ one }) => ({
  partner: one(partners, {
    fields: [commissions.partnerId],
    references: [partners.id],
  }),
  order: one(orders, {
    fields: [commissions.orderId],
    references: [orders.id],
  }),
}));

export const warrantyClaimsRelations = relations(warrantyClaims, ({ one }) => ({
  deliverable: one(deliverables, {
    fields: [warrantyClaims.deliverableId],
    references: [deliverables.id],
  }),
  order: one(orders, {
    fields: [warrantyClaims.orderId],
    references: [orders.id],
  }),
  user: one(users, {
    fields: [warrantyClaims.userId],
    references: [users.id],
  }),
}));

export const suppliersRelations = relations(suppliers, ({ many }) => ({
  deliverables: many(deliverables),
  stockAccounts: many(stockAccounts),
}));

export const stockAccountsRelations = relations(stockAccounts, ({ one }) => ({
  supplier: one(suppliers, {
    fields: [stockAccounts.supplierId],
    references: [suppliers.id],
  }),
  product: one(products, {
    fields: [stockAccounts.productId],
    references: [products.id],
  }),
}));

export const pushSubscriptionsRelations = relations(
  pushSubscriptions,
  ({ one }) => ({
    user: one(users, {
      fields: [pushSubscriptions.userId],
      references: [users.id],
    }),
  }),
);

// ---------------------------------------------------------------------------
// CRM assistant (Ask AI). Every Claude call is metered so the AI cost can be
// tracked; every question and answer is logged for review.
// ---------------------------------------------------------------------------

export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    at: timestamp("at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    feature: text("feature").notNull(), // assistant | support_bot | testing
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    costMicros: integer("cost_micros").notNull().default(0), // millionths of a dollar
    ok: boolean("ok").notNull().default(true),
  },
  (t) => [index("ai_usage_at_idx").on(t.at)],
);

export const assistantLog = pgTable(
  "assistant_log",
  {
    id: id(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    question: text("question").notNull(),
    answer: text("answer").notNull(),
    ok: boolean("ok").notNull().default(true),
    lookups: jsonb("lookups").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("assistant_log_created_idx").on(t.createdAt)],
);

// ---------------------------------------------------------------- AI Discord support bot

/**
 * One row per Discord server the support bot works in. `mode` starts "off":
 * nothing is read until the owner turns it on (the server owner's consent
 * comes first). Only channels under `ticketCategoryIds` are ever read.
 */
export const supportServers = pgTable("support_servers", {
  id: id(),
  guildId: text("guild_id").notNull().unique(),
  name: text("name").notNull(),
  mode: text("mode").notNull().default("off"), // off | draft | auto
  ticketCategoryIds: jsonb("ticket_category_ids").$type<string[]>().notNull().default([]),
  staffRoleIds: jsonb("staff_role_ids").$type<string[]>().notNull().default([]),
  // Only channels whose name starts with this are tickets (e.g. "ticket-"); empty = every channel in the categories.
  ticketPrefix: text("ticket_prefix").notNull().default(""),
  createdAt: createdAt(),
});

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: id(),
    serverId: text("server_id")
      .notNull()
      .references(() => supportServers.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull().unique(),
    name: text("name").notNull(),
    openerId: text("opener_id"),
    openerName: text("opener_name"),
    status: text("status").notNull().default("active"), // active | escalated | resolved
    aiPaused: boolean("ai_paused").notNull().default(false),
    pauseReason: text("pause_reason"),
    humanJoined: boolean("human_joined").notNull().default(false),
    category: text("category"),
    summary: text("summary"),
    lastMessageId: text("last_message_id"),
    openedAt: timestamp("opened_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true, mode: "date" }),
    firstReplyAt: timestamp("first_reply_at", { withTimezone: true, mode: "date" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
    learned: boolean("learned").notNull().default(false),
  },
  (t) => [index("support_tickets_status_idx").on(t.status)],
);

/** Ticket messages, redacted before storage. Screenshots are never stored, only their names. */
export const supportMessages = pgTable(
  "support_messages",
  {
    id: id(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
    discordMessageId: text("discord_message_id").notNull().unique(),
    authorId: text("author_id").notNull(),
    authorName: text("author_name").notNull(),
    role: text("role").notNull(), // student | staff | bot | self
    content: text("content").notNull(),
    attachments: jsonb("attachments").$type<{ name: string; image: boolean }[]>().notNull().default([]),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => [index("support_messages_ticket_idx").on(t.ticketId, t.sentAt)],
);

/** AI replies: waiting for approval, sent, or rejected. One per student message at most. */
export const supportDrafts = pgTable(
  "support_drafts",
  {
    id: id(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
    replyToMessageId: text("reply_to_message_id").notNull().unique(),
    body: text("body").notNull(),
    status: text("status").notNull().default("pending"), // pending | sending | sent | rejected | superseded
    escalate: boolean("escalate").notNull().default(false),
    category: text("category"),
    reason: text("reason"),
    auto: boolean("auto").notNull().default(false),
    edited: boolean("edited").notNull().default(false),
    sentMessageId: text("sent_message_id"),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("support_drafts_status_idx").on(t.status)],
);

/** What the bot knows. Only "approved" entries reach the AI; everything else waits for the owner. */
export const supportKnowledge = pgTable(
  "support_knowledge",
  {
    id: id(),
    kind: text("kind").notNull(), // instruction | faq | guide | example
    title: text("title").notNull(),
    body: text("body").notNull(),
    status: text("status").notNull().default("pending"), // pending | approved | archived
    source: text("source").notNull().default("manual"), // manual | correction | ticket | import
    sourceTicketId: text("source_ticket_id").references(() => supportTickets.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("support_knowledge_status_idx").on(t.status)],
);

// ---------------------------------------------------------------------------
// Ticket delivery: a partner sends a unit it received to one student's ticket.
// Everything here is unused until its switches are on (src/lib/delivery/config.ts).
// No row in these tables ever holds a sign-in detail, a link or a plain token.
// ---------------------------------------------------------------------------

/** The database half of each switch. No row means off. */
export const deliverySwitches = pgTable(
  "delivery_switches",
  {
    key: text("key").primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    updatedByUserId: text("updated_by_user_id").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [check("delivery_switches_key_ck", sql`${t.key} in ('comparison', 'claims', 'distribution')`)],
);

/** Which Discord ticket categories belong to which partner. One partner per category, several categories per partner. */
export const partnerTicketCategories = pgTable(
  "partner_ticket_categories",
  {
    categoryId: text("category_id").primaryKey(),
    serverId: text("server_id")
      .notNull()
      .references(() => supportServers.id),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    assignedByUserId: text("assigned_by_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("partner_ticket_categories_partner_idx").on(t.partnerId)],
);

/** What the last comparison saw for one ticket: ids and permissions as a fingerprint, never message text. */
export const ticketEvidence = pgTable(
  "ticket_evidence",
  {
    channelId: text("channel_id").primaryKey(),
    serverId: text("server_id")
      .notNull()
      .references(() => supportServers.id),
    ticketName: text("ticket_name").notNull(),
    // ready | confirm | waiting | left | no, as src/lib/support/eligibility.ts decides. Null until read once.
    state: text("state"),
    reason: text("reason"),
    studentId: text("student_id"),
    studentName: text("student_name"),
    evidenceHash: text("evidence_hash"),
    result: text("result").notNull(),
    // What went wrong the last time, as a status only. Never a name or a message.
    error: text("error"),
    failures: integer("failures").notNull().default(0),
    checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    index("ticket_evidence_server_idx").on(t.serverId, t.checkedAt),
    check("ticket_evidence_result_ck", sql`${t.result} in ('new', 'same', 'changed', 'closed', 'hidden', 'moved', 'failed')`),
  ],
);

/**
 * The owner said who an unclear ticket belongs to. It stands only while the
 * ticket's evidence is exactly what the owner was looking at. Rows are ended,
 * never deleted, so who confirmed what stays on record.
 */
export const ticketConfirmations = pgTable(
  "ticket_confirmations",
  {
    id: id(),
    serverId: text("server_id")
      .notNull()
      .references(() => supportServers.id),
    channelId: text("channel_id").notNull(),
    discordUserId: text("discord_user_id").notNull(),
    discordName: text("discord_name").notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    // Why the ticket was unclear at that moment.
    reason: text("reason").notNull(),
    confirmedByUserId: text("confirmed_by_user_id")
      .notNull()
      .references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
    endedReason: text("ended_reason"),
    endedByUserId: text("ended_by_user_id").references(() => users.id),
  },
  (t) => [
    uniqueIndex("ticket_confirmations_active_uq").on(t.channelId).where(sql`${t.endedAt} is null`),
    check("ticket_confirmations_ended_ck", sql`(${t.endedAt} is null) = (${t.endedReason} is null)`),
    check("ticket_confirmations_reason_ck", sql`${t.endedReason} is null or ${t.endedReason} in ('revoked', 'evidence_changed', 'confirmed_again')`),
  ],
);

/** One line per comparison run. Counts only. */
export const ticketComparisonRuns = pgTable(
  "ticket_comparison_runs",
  {
    id: id(),
    // "nightly" | "owner"
    trigger: text("trigger").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    counts: jsonb("counts").$type<Record<string, number>>(),
    // Servers that could not be read at all, as statuses only.
    errors: jsonb("errors").$type<string[]>(),
  },
  (t) => [index("ticket_comparison_runs_started_idx").on(t.startedAt)],
);

/**
 * One unit sent to one student. The database allows one live send per unit,
 * and none ever again once a student has opened it. The claim link's token is
 * kept only as a SHA-256. "Claimed" cannot be stored without the chosen
 * student's own Discord id, and "notified" not without Discord's message id.
 */
export const unitDistributions = pgTable(
  "unit_distributions",
  {
    id: id(),
    slotId: text("slot_id")
      .notNull()
      .references(() => accountSlots.id),
    // The account that was in the unit when it was sent. If the unit is given another one, the link stops.
    stockAccountId: text("stock_account_id")
      .notNull()
      .references(() => stockAccounts.id),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id),
    serverId: text("server_id")
      .notNull()
      .references(() => supportServers.id),
    channelId: text("channel_id").notNull(),
    ticketName: text("ticket_name").notNull(),
    recipientDiscordId: text("recipient_discord_id").notNull(),
    // Display name when the ticket was picked. A label only, never evidence.
    recipientName: text("recipient_name").notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    // Set when the owner had confirmed the student.
    confirmationId: text("confirmation_id").references(() => ticketConfirmations.id),
    state: text("state").notNull().default("selected"),
    // Made in the browser once per confirm, so a double click is one send.
    requestKey: text("request_key").notNull(),
    // The send on the original unit, when this unit is its replacement.
    originalDistributionId: text("original_distribution_id"),
    createdByMemberId: text("created_by_member_id")
      .notNull()
      .references(() => partnerMembers.id),
    createdAt: createdAt(),
    noticeTokenHash: text("notice_token_hash").notNull().unique(),
    noticeStartedAt: timestamp("notice_started_at", { withTimezone: true, mode: "date" }),
    noticeMessageId: text("notice_message_id").unique(),
    // A status only, for example "Discord answered 403".
    noticeError: text("notice_error"),
    notifiedAt: timestamp("notified_at", { withTimezone: true, mode: "date" }),
    // The first opening must happen before this.
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    claimedDiscordId: text("claimed_discord_id"),
    claimedName: text("claimed_name"),
    // After the first opening, the student can open it again until this.
    accessEndsAt: timestamp("access_ends_at", { withTimezone: true, mode: "date" }),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
    // partner | accshopp | confirmation_revoked | not_sent | not_opened
    endedReason: text("ended_reason"),
    endedByMemberId: text("ended_by_member_id").references(() => partnerMembers.id),
    endedByUserId: text("ended_by_user_id").references(() => users.id),
  },
  (t) => [
    uniqueIndex("unit_distributions_live_uq")
      .on(t.slotId)
      .where(sql`${t.state} in ('selected', 'notifying', 'notified', 'claimed') or ${t.claimedAt} is not null`),
    uniqueIndex("unit_distributions_request_uq").on(t.partnerId, t.requestKey),
    index("unit_distributions_partner_idx").on(t.partnerId, t.createdAt),
    index("unit_distributions_channel_idx").on(t.channelId),
    check("unit_distributions_state_ck", sql`${t.state} in ('selected', 'notifying', 'notified', 'claimed', 'failed', 'expired', 'revoked')`),
    check("unit_distributions_notified_ck", sql`(${t.notifiedAt} is null) = (${t.noticeMessageId} is null) and (${t.state} <> 'notified' or ${t.notifiedAt} is not null)`),
    check(
      "unit_distributions_claimed_ck",
      sql`(${t.state} <> 'claimed' or ${t.claimedAt} is not null) and num_nonnulls(${t.claimedAt}, ${t.claimedDiscordId}, ${t.claimedName}, ${t.accessEndsAt}) in (0, 4) and (${t.claimedDiscordId} is null or ${t.claimedDiscordId} = ${t.recipientDiscordId})`,
    ),
  ],
);

/** A student who signed in with Discord, for one send only and a short time. Only the token's SHA-256 is stored. */
export const unitClaimSessions = pgTable(
  "unit_claim_sessions",
  {
    id: id(),
    distributionId: text("distribution_id")
      .notNull()
      .references(() => unitDistributions.id),
    tokenHash: text("token_hash").notNull().unique(),
    discordUserId: text("discord_user_id").notNull(),
    discordName: text("discord_name").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("unit_claim_sessions_distribution_idx").on(t.distributionId, t.createdAt)],
);


/**
 * Card checkout settings, one row per processor (only "blitz" today). Secrets
 * are AES-256-GCM encrypted with the credential key and never sent back to the
 * browser; the admin sees only the last four characters.
 */
export const paymentSettings = pgTable("payment_settings", {
  id: text("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  processor: text("processor").notNull().default("STRIPE"), // STRIPE | PAYPAL
  secretCiphertext: bytea("secret_ciphertext"),
  secretIv: bytea("secret_iv"),
  secretAuthTag: bytea("secret_auth_tag"),
  keyVersion: integer("key_version"),
  keyHint: text("key_hint"),
  keyMode: text("key_mode"), // live | test
  hasWebhookSecret: boolean("has_webhook_secret").notNull().default(false),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Purchasing: supplier purchase orders, deliveries against them, and a
// manually recorded payment ledger. Records only: nothing here moves money,
// talks to a bank or messages a supplier.
// ---------------------------------------------------------------------------

/**
 * One purchase order to one supplier: units at an agreed unit price.
 * `status` is draft | ordered | partial | received | cancelled. Quantity and
 * price can change only while draft; every change is in the events table.
 */
export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: id(),
    reference: text("reference").notNull(),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    units: integer("units").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    // prepay | after_receipt
    paymentTerms: text("payment_terms").notNull().default("prepay"),
    expectedOn: date("expected_on", { mode: "string" }),
    notes: text("notes"),
    status: text("status").notNull().default("draft"),
    orderedAt: timestamp("ordered_at", { withTimezone: true, mode: "date" }),
    // Set on cancel: the units still owed at that moment, no longer expected.
    unitsCancelled: integer("units_cancelled").notNull().default(0),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    cancelReason: text("cancel_reason"),
    // Excluded from finance figures (synthetic or practice entries).
    isTest: boolean("is_test").notNull().default(false),
    createdBy: text("created_by").references(() => users.id),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("purchase_orders_reference_uq").on(t.reference),
    uniqueIndex("purchase_orders_key_uq").on(t.idempotencyKey),
    index("purchase_orders_supplier_idx").on(t.supplierId),
  ],
);

/** Append-only history of every purchase order change. Never updated. */
export const purchaseOrderEvents = pgTable(
  "purchase_order_events",
  {
    id: id(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    action: text("action").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    actorUserId: text("actor_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("purchase_order_events_po_idx").on(t.purchaseOrderId, t.createdAt)],
);

/**
 * One delivery from a supplier against a purchase order. The accounts in it
 * are ordinary stock rows (purchase_receipt_id), reviewed and approved on
 * Inventory as before; submitted, pending, accepted and rejected counts are
 * read from those rows.
 */
export const purchaseReceipts = pgTable(
  "purchase_receipts",
  {
    id: id(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (t) => [
    index("purchase_receipts_po_idx").on(t.purchaseOrderId),
    uniqueIndex("purchase_receipts_key_uq").on(t.idempotencyKey),
  ],
);

/**
 * What happens to one rejected unit: replace (the supplier sends another,
 * still owed), credit (not owed; any money paid for it stays with the
 * supplier as credit), refund (not owed; cash expected back and recorded in
 * the ledger when it lands) or write_off. One outcome per unit, so it is
 * never counted twice. Money moves only through supplier_payments.
 */
export const purchaseUnitOutcomes = pgTable(
  "purchase_unit_outcomes",
  {
    id: id(),
    purchaseOrderId: text("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    stockAccountId: text("stock_account_id")
      .notNull()
      .references(() => stockAccounts.id),
    outcome: text("outcome").notNull(),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("purchase_unit_outcomes_stock_uq").on(t.stockAccountId)],
);

/**
 * Manually recorded money between the shop and a supplier, in USD cents.
 * kind: advance | payment (cash to the supplier), refund (cash back from
 * the supplier), credit (supplier credit note, no cash). Append-only: a
 * mistake is fixed by a reversal row (`reversesId`, negative amount) and,
 * if needed, a new entry. One reversal per entry.
 */
export const supplierPayments = pgTable(
  "supplier_payments",
  {
    id: id(),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    kind: text("kind").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    method: text("method"),
    reference: text("reference"),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    note: text("note"),
    reversesId: text("reverses_id"),
    isTest: boolean("is_test").notNull().default(false),
    createdBy: text("created_by").references(() => users.id),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (t) => [
    index("supplier_payments_supplier_idx").on(t.supplierId, t.paidOn),
    index("supplier_payments_po_idx").on(t.purchaseOrderId),
    uniqueIndex("supplier_payments_key_uq").on(t.idempotencyKey),
    uniqueIndex("supplier_payments_reverses_uq").on(t.reversesId),
  ],
);

/**
 * Low-stock threshold per product: when approved, unassigned stock falls
 * below `minReady`, the admin sees an alert. Internal only; nothing is sent
 * to suppliers or customers.
 */
export const stockThresholds = pgTable("stock_thresholds", {
  productId: text("product_id")
    .primaryKey()
    .references(() => products.id, { onDelete: "cascade" }),
  minReady: integer("min_ready").notNull().default(0),
  updatedBy: text("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Purchasing connector: the owner's own assistant (src/lib/connector)
// ---------------------------------------------------------------------------

/** The delivery estimate buyers see and how many units may wait at once. One row, id "main"; no row means the default. */
export const deliverySettings = pgTable("delivery_settings", {
  id: text("id").primaryKey(),
  minDays: integer("min_days").notNull(),
  maxDays: integer("max_days").notNull(),
  /** What buyers are promised, in hours from payment. The two day columns above stay for older code. */
  maxHours: integer("max_hours").notNull().default(24),
  /** The usual target, shown as a target and never as a promise. */
  targetMinHours: integer("target_min_hours").notNull().default(1),
  targetMaxHours: integer("target_max_hours").notNull().default(5),
  /** Null means no limit. */
  capacity: integer("capacity"),
  accepting: boolean("accepting").notNull().default(true),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

/** One row, id "main". No row means off, which is how it starts. */
export const connectorSettings = pgTable("connector_settings", {
  id: text("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

/** Apps that introduced themselves. Being listed gives them nothing. */
export const connectorApps = pgTable("connector_apps", {
  clientId: text("client_id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: createdAt(),
});

/** One-time codes between "Connect" and the first token. Gone after use or five minutes. */
export const connectorCodes = pgTable("connector_codes", {
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull(),
  appName: text("app_name").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  challenge: text("challenge").notNull(),
  /** The one server address this may be used at. */
  resource: text("resource").notNull(),
  write: boolean("write").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
});

/** A connected app. Tokens are kept as hashes only. Disconnecting deletes the row. */
export const connectorGrants = pgTable(
  "connector_grants",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    appName: text("app_name").notNull(),
    resource: text("resource").notNull(),
    write: boolean("write").notNull(),
    /** What the owner switched on for this app beyond purchasing (GROUPS in src/lib/connector/rules.ts). Starts empty. */
    groups: text("groups").array().notNull().default(sql`'{}'::text[]`),
    accessHash: text("access_hash").notNull(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true, mode: "date" }).notNull(),
    refreshHash: text("refresh_hash").notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true, mode: "date" }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
    /** Calls in the current minute. */
    minute: timestamp("minute", { withTimezone: true, mode: "date" }),
    calls: integer("calls").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("connector_grants_access_uq").on(t.accessHash),
    uniqueIndex("connector_grants_refresh_uq").on(t.refreshHash),
    index("connector_grants_user_idx").on(t.userId),
  ],
);

/**
 * An entry shown to the owner and not saved yet. Confirming reads the input
 * from here, never from the caller, and stores the receipt on the same row,
 * so a second confirm answers with the first receipt. The grant is kept as
 * plain text because a confirmed row outlives a disconnected app.
 */
export const connectorPreviews = pgTable(
  "connector_previews",
  {
    id: text("id").primaryKey(),
    grantId: text("grant_id").notNull(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    /** Hash of the input and of the records it was worked out from. */
    fingerprint: text("fingerprint").notNull(),
    /** Hash of the totals the owner was shown. Saving must end on the same ones. */
    outcome: text("outcome").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }),
    receipt: jsonb("receipt").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("connector_previews_expires_idx").on(t.expiresAt)],
);

/**
 * Anonymous counting of shop visits, one row per step a visit reached. `visit`
 * is a random number the browser makes for one tab and forgets with it. No
 * name, email, address, IP, page address or browser details are kept.
 */
export const shopVisits = pgTable(
  "shop_visits",
  {
    visit: text("visit").notNull(),
    step: text("step").notNull(),
    device: text("device").notNull(),
    /** How this visitor last reached the shop, from the source cookie. */
    source: text("source").notNull(),
    tag: text("tag"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.visit, t.step] }),
    index("shop_visits_created_idx").on(t.createdAt),
    check("shop_visits_step_ck", sql`${t.step} in ('shop', 'product', 'checkout')`),
    check("shop_visits_device_ck", sql`${t.device} in ('phone', 'computer', 'unknown')`),
    check("shop_visits_source_ck", sql`${t.source} in ('tag', 'ref', 'direct', 'unknown')`),
  ],
);

// ---------------------------------------------------------------------------
// Account delivery: a paid site order's accounts handed to its buyer by a
// private link in an email. No row here ever holds a sign-in detail, a code or
// a link: the details stay on the stock account and are read when the buyer
// opens them. Nothing is used until its two switches are on
// (src/lib/account-delivery/config.ts).
// ---------------------------------------------------------------------------

/** One row, id "main". The owner's half of the switch. No row means off. */
export const accountDeliverySettings = pgTable("account_delivery_settings", {
  id: text("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

/** One press of Deliver: some of an order's accounts, to one buyer. */
export const accountDeliveries = pgTable(
  "account_deliveries",
  {
    id: id(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    // The email on the order when it was sent. The link and its codes only ever go here.
    recipientEmail: text("recipient_email").notNull(),
    // Made once per review, so a double click or a retried request is one delivery.
    requestKey: text("request_key").notNull().unique(),
    state: text("state").notNull().default("sending"),
    // The moment of handover printed in the email. The accounts get exactly this date once it was sent.
    handoverAt: timestamp("handover_at", { withTimezone: true, mode: "date" }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true, mode: "date" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_deliveries_order_idx").on(t.orderId, t.createdAt),
    check("account_deliveries_state_ck", sql`${t.state} in ('sending', 'sent', 'uncertain', 'failed', 'cancelled')`),
    check("account_deliveries_sent_ck", sql`(${t.state} = 'sent') = (${t.sentAt} is not null)`),
  ],
);

export const accountDeliveryUnits = pgTable(
  "account_delivery_units",
  {
    id: id(),
    deliveryId: text("delivery_id")
      .notNull()
      .references(() => accountDeliveries.id, { onDelete: "cascade" }),
    deliverableId: text("deliverable_id")
      .notNull()
      .references(() => deliverables.id, { onDelete: "cascade" }),
    // The stock account it held when sent. If the unit holds another one, the link stops for it.
    stockAccountId: text("stock_account_id").notNull(),
    // "Account 2" on the order, so the email, the page and the admin say the same.
    position: integer("position").notNull(),
    // False once the delivery was cancelled, so the unit can go out another way.
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    index("account_delivery_units_delivery_idx").on(t.deliveryId),
    uniqueIndex("account_delivery_units_active_uq").on(t.deliverableId).where(sql`${t.active}`),
  ],
);

/** Every private link, and the sending of the email that carried it. */
export const accountDeliveryLinks = pgTable(
  "account_delivery_links",
  {
    id: id(),
    deliveryId: text("delivery_id")
      .notNull()
      .references(() => accountDeliveries.id, { onDelete: "cascade" }),
    // "first" | "reissue"
    purpose: text("purpose").notNull(),
    // SHA-256 of the link's token. The token itself is worked out again from a server secret when the same email has to be sent again.
    tokenHash: text("token_hash").notNull().unique(),
    // What the email says (order code, product, dates), kept so a retry sends the very same email.
    mail: jsonb("mail").notNull(),
    sendState: text("send_state").notNull().default("sending"),
    attempts: integer("attempts").notNull().default(1),
    lastTriedAt: timestamp("last_tried_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    providerId: text("provider_id"),
    // What the email service reported afterwards: "delayed" | "arrived" | "bounced" | "complained". Null: nothing yet.
    arrival: text("arrival"),
    arrivalAt: timestamp("arrival_at", { withTimezone: true, mode: "date" }),
    // The provider's error name only.
    error: text("error"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_delivery_links_delivery_idx").on(t.deliveryId, t.createdAt),
    uniqueIndex("account_delivery_links_live_uq").on(t.deliveryId).where(sql`${t.revokedAt} is null`),
    check("account_delivery_links_state_ck", sql`${t.sendState} in ('sending', 'sent', 'uncertain', 'failed')`),
    check("account_delivery_links_arrival_ck", sql`${t.arrival} is null or ${t.arrival} in ('delayed', 'arrived', 'bounced', 'complained')`),
    index("account_delivery_links_provider_idx").on(t.providerId),
  ],
);

/** The code emailed to the buyer when they open the link. Only an HMAC of it is stored. */
export const accountAccessCodes = pgTable(
  "account_access_codes",
  {
    id: id(),
    linkId: text("link_id")
      .notNull()
      .references(() => accountDeliveryLinks.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("account_access_codes_link_idx").on(t.linkId, t.createdAt)],
);

/** A buyer who entered the code, for that one link and a short time. Only the token's SHA-256 is stored. */
export const accountAccessSessions = pgTable(
  "account_access_sessions",
  {
    id: id(),
    linkId: text("link_id")
      .notNull()
      .references(() => accountDeliveryLinks.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("account_access_sessions_link_idx").on(t.linkId)],
);
