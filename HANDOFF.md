# ACCSHOPP — Handoff

Premium storefront + integrated CRM for selling established TikTok Affiliate accounts.
Next.js 16 (App Router) · Neon Postgres · Drizzle · Auth.js · PayPal/Venmo + card (Blitz) + Zelle · Resend.

## Status: deployed & live

- **Production:** https://accshop-six.vercel.app (public, rendering off Neon)
- **Vercel project:** `aatir-siddiquis-projects/accshop` (framework preset set to `nextjs`)
- **Database:** Neon Postgres — schema migrated + seeded
- Build clean, 17/17 unit tests pass, all routes verified 200 / correct auth redirects

## What works right now

- Full storefront: home, catalog, product, testimonials, warranty, contact, bulk inquiry, partner program
- Checkout: pay-by-app rails (PayPal, Venmo, Cash App) with a unique order-code note, admin-confirmed. Stripe Checkout and the Zelle rail are still wired up but card checkout is paused, so checkout only offers the app rails
- Customer dashboard: order pipeline, one-time encrypted credential reveal, warranty countdown, claims
- Admin CRM: orders workbench, customers/LTV, partners + pricing rules + commissions, suppliers, application/inquiry/claim queues, reporting (revenue/margin, rail mix per payment method)
- Manual order log on Admin → Overview: the owner types in a customer name, date, and amount (profit optional) for one-off orders taken outside the site; the amount is added into the Overview's revenue cards for the selected period and all time (`manual_orders` table, `src/actions/admin/manual-orders.ts`)
- Manual bulk-order log on Admin → Overview: the owner types in coach name, account count, revenue, and profit for off-site bulk supply deals; those amounts are added into the Overview's revenue/profit cards for the selected period and all time (`bulk_sales` table, `src/actions/admin/bulk-sales.ts`)
- Auth gating verified: `/dashboard` + `/admin` redirect unauthenticated users; non-admins get 404 on `/admin`
- Cron (`/api/cron/expire-zelle`) protected (401 without secret), sweeps any unpaid manual order after 48h; Stripe webhook route live

## Website V2 follow-up (2026-12-24, needs migration 0039)

- **Migration 0039** is additive: `orders.eta_hours`, `delivery_settings.max_hours / target_min_hours / target_max_hours` (24, 1, 5) and `bulk_inquiries.archived_at / archive_note`. Apply it before the code goes live: the new code reads these columns on every order and at checkout. The old code runs fine on it.
- **Delivery promise is in hours.** Buyers see "Estimated delivery: within 24 hours of payment. Our usual target: 1 to 5 hours", from one setting (Admin, Products). `src/lib/delivery-window.ts` holds all the wording. A new order saves its own promise in `eta_hours`; an order placed while it was in days keeps its days, and one without a promise gets none. The day columns are still written (0 to 1) so older code reads something true.
- **Late orders:** the Overview shows orders past their promise and orders past the usual target. The hourly card check also alerts the phone once for each (`src/lib/orders/late.ts`). The clock starts at `paid_at`, which for PayPal and Venmo is when the owner confirms the payment.
- **Card paused:** with "Card checkout on" unticked and the key kept, `cardState()` is `paused`. Checkout offers PayPal and Venmo only (`checkoutRails()`; Cash App is no longer offered), says card payments are paused, and an order whose card page failed can't go back to the card. The webhook, return page and hourly check keep working for card pages already open. Never use Disconnect Blitz for a pause, it deletes the key. Payment links are separate from this switch, as before; the form now warns.
- **Affiliate credit:** a typed code that can't be credited (typo, promo code, switched off affiliate) leaves the saved link its credit. A real typed code still wins, and typing your own code credits nobody. A `?code=` link opened while another code is saved goes through `/r/CODE?to=`, which replaces the saved code only if the new one is real. A partner buying at retail with an affiliate's code used to earn both a partner and an affiliate commission; now only the affiliate earns (no live order was ever affected).
- **Archived inquiries:** `/admin/inquiries?view=archived`, with Restore. Left out of the list, Overview, funnel, Ask AI and the 30 day "asked again" match. `scripts/archive-test-inquiries.mts` archives the 22 the owner confirmed as test data: dry run by default, all or nothing, full copy in `audit_logs`, `--restore` undoes it.
- **Not built:** a private link that shows a retail buyer their login. "Email account to customer" still puts the login itself in the email, so `login_details` stays off.

## ChatGPT connection: five more stages, each its own switch (2026-12-23, needs migration 0036)

- Per app switches on `/admin/connector` (column `connector_grants.groups`, migration 0036, additive). All off on every connection until the owner switches one on; a connected app keeps exactly its purchasing tools until then. No reconnect needed.
- Groups in `src/lib/connector`: `records` (reads only), `steps` (purchase order steps), `desk` (sources, notes, stock alerts), `sales` (manual sales, corrections, account costs), `completed` (deliveries and outside payments that already happened), `care` (claim in review, stock rejection). Each change is a `Kind`; `entries.ts` runs them all the same way: preview rolled back, confirm repeats the work and refuses if anything moved.
- Nothing inside a Kind may email, push, revalidate a page or read through another connection. The tests enforce it.
- Shared save steps now used by admin and connection: `src/lib/sales/entries.ts`, `settleOrderPaid` in `mark-paid.ts` (records only; `markOrderPaid` still does the emails).
- Differences from the admin, on purpose: a payment recorded here sends the buyer no confirmation email, and a claim put in review sends none.
- Refused: a delivery that would show the buyer a login or open one in a partner's portal, card orders, payment link totals, stock in use.
- No undo: order placed, order cancelled, unit outcome, delivery (the day can be corrected in the admin), outside payment, claim in review, stock rejection.
- Historical archive dropped from the portal launch by the owner: `HISTORICAL_IMPORT` removed in Vercel, links gone from the Partners page, code and empty tables kept. Nothing was ever imported.
- Checked: every tool on a temporary copy of the live database, five confirmations at once saved once each.

## Approved rollout (2026-12-23, no migration)

- The owner approved: the waiting orders page with real orders (`FULFILLMENT_VIEW=on`, reads only) and the import controls for the old delivery sheet (`HISTORICAL_IMPORT=on`). `HISTORICAL_ARCHIVE_PORTAL` stays off. The owner does the import; after it, take `HISTORICAL_IMPORT` out again (undo keeps working).
- A payment link made by hand stays open 48 hours unless another length is picked (`DEFAULT_EXPIRY_DAYS`). 500 units per order stays the limit; there is none across orders.
- **Migrations are applied by hand before a deploy** (`npm run db:migrate`). The migration at server start is gone: its files were never in the bundle, so it failed on every cold start and did nothing.

## "How did you hear about us?" at checkout (2026-12-23, migration 0033)

No switch: it is on once deployed.

- One optional list on the retail checkout, "Skip this" by default. Never shown to an approved partner, on `/pay/w` or in the portal. An answer sent by a partner anyway is ignored.
- `HEARD_FROM` in `src/lib/sources/constants.ts` maps each answer to an existing channel and platform. The database checks the same keys, so a new answer needs a migration.
- The answer is always kept in `sale_sources.heard_from`. It becomes the last source (`buyer_said`, no date) only when that is unknown or a direct visit and no tracked link was the first touch. Correcting the source or moving the sale to bulk leaves the answer as said.
- It is read outside the checkout form check (`src/actions/checkout.ts`), so a missing or made up value never stops a purchase. Credit, commission, price and discount never read it.
- Shown on the sale's source card and in "What buyers said at checkout" on `/admin/sources`. The ASID feed is unchanged: an answer that became the source counts there as a normal source, without a mark.
- Tests: `tests/unit/checkout-source.test.ts`.

## ChatGPT purchasing connection (2026-12-23, needs migration 0032)

The owner approved a private connection for their own ChatGPT: reads, and four entries they confirm. On branch `claude/purchasing-connector`, not released yet. It starts off.

- **Setup:** set `CONNECTOR_OWNER_EMAILS` to the email the owner signs in to `/admin` with (commas for several), and make sure `APP_URL` is the exact address people use, with no redirect. Then the owner opens More, ChatGPT connection (`/admin/connector`), turns it on and follows the steps there. With the variable empty nobody can turn it on or approve.
- **Who:** the shop has one shared admin role, so the role alone is not enough: the account must be an admin, be listed, and be signed in on at least one device. Checked on every call, refresh and save. Losing any of these disconnects every app. Off deletes all tokens.
- **Reads** (`src/lib/connector/tools.ts`): suppliers (name, price), orders, deliveries, payments, balances, stock not on a delivery (id and date). Columns are named one by one. Never logins, contacts, notes, references, private links, customers or sales.
- **Entries** (`src/lib/connector/entries.ts`): purchase order (saved as a draft), delivery, payment already made (up to 5 lines for one transfer), reversal of a payment. A preview is a real save that is rolled back. `confirm_entry` takes only the preview id, works once, within 10 minutes, and refuses when the records or the totals differ. Refunds, credits, marking ordered, cancelling and rejected units stay in Purchasing. A delivery has no undo anywhere in the shop.
- **Audit:** the usual `audit_logs` rows and order history, by the owner, with `via: connector`.
- **Migration 0032** only creates five `connector_*` tables. Nothing old reads them.
- **Tests:** `tests/unit/connector.test.ts`.

## Partner ticket delivery (2026-12-23, migration 0035, ALL OFF)

A partner sends a received unit to a student's Discord ticket, and only that student can open it. Built and tested with invented data on branch `claude/ticket-delivery`; never run against the real Discord server or the live database.

- **Switches** (`src/lib/delivery/config.ts`): each needs an environment value of exactly `on` AND a row in `delivery_switches` that the owner turns on at `/admin/support/delivery`. `TICKET_COMPARISON` (nightly comparison, owner confirmation), `UNIT_CLAIMS` (claim page and notices), `PARTNER_DISTRIBUTION` (the Distribute button; also needs `PARTNER_PORTAL` and claims). Off: new routes are not found and nothing new shows. The one exception is `/admin/support/delivery-preview`, admin only, invented data, no database and no Discord.
- **Turn on in this order:** comparison, claims, distribution. **Turn off in reverse,** on the owner page first. Keep `UNIT_CLAIMS=on` in the environment after real sends: with it off the support bot no longer holds back screenshots in tickets where a unit was sent.
- **Discord sign-in:** `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, redirect address `APP_URL` + `/api/claim/callback`, scope `identify` only. The bot needs View Channel, Read Message History and Send Messages in the ticket categories.
- **Categories:** a partner sees only tickets in the categories assigned to it on the owner page. Assign the overflow category too.
- **Cron:** `/api/cron/tickets` checks `CRON_SECRET`, then its switch. NOT scheduled. To schedule it add `{ "path": "/api/cron/tickets", "schedule": "37 8 * * *" }` to `vercel.json`.
- **States:** selected, notifying, notified, claimed, failed, expired, revoked. One live send per unit and never another after a claim, both by unique index. Notified for 72 hours, open again for 24 hours after the claim. Only a claim makes a unit distributed. A notice whose answer was lost stays "notifying" until the ticket is read again; it is never sent twice.
- **Owner confirmation** stands only while the ticket's evidence (ids and permissions, never names or messages) is the same. Whatever ends it also stops an unopened send that relied on it (`endConfirmation`). A change is noticed when the ticket is next read: the nightly run, a partner's list, or a send. Not at the claim itself.
- **Claim:** the link is a random token kept as a SHA-256; opening it changes nothing. "Show my details" checks the Discord ID, server membership, state, payment, handover and the account again, then decrypts, claims and writes the audit row in one transaction (`openUnitForStudent`). The partner's own access ends there.
- **Support bot:** notices are recognised by their stored link and are never read, stored or sent to the AI. With `UNIT_CLAIMS=on`, a screenshot in a ticket with a sent unit goes to a person, also when that can't be checked.
- **Tests:** `tests/unit/ticket-delivery.test.ts`, `ticket-claim`, `ticket-support-bot`, `ticket-delivery-admin`, on a stand-in for Discord at the level of web requests.

## Sale sources (2026-12-23, needs migration 0031)

Aashir approved recording where each NEW sale came from. Reporting only: no price, credit, commission, stock or total reads it. On branch `claude/sale-source`, not released yet.

- **Migration 0031** only creates `sale_sources` (one row per sale, on exactly one of site order, bulk sale or manual order; unique; goes when the sale is deleted) and `source_tags` (the owner's tracked links). No backfill: an older sale has no row, reads "Not recorded", and can't be given one.
- **Channel** (last touch counted, first kept beside it), **platform**, **link**, **how it is known**. Buyer type, repeat status and payment method are worked out from the sale (`src/lib/sources/report.ts`), never stored, except when a site order is moved to bulk: its payment method and buyer id are kept on the row because the order is gone.
- **Tracked links:** `/accounts?src=live-7k3mq9`, made on `/admin/sources`; tags are random, names stay in admin. The proxy keeps first and last touch in the cookie `acc_src` (90 days) and reloads without `?src=`. A plain visit is written only when nothing is stored. "Website" needs `Sec-Fetch-Site: none`, no referrer and no `ref`, `code`, `utm_` or click id on the address; anything else is Unknown. The affiliate cookie and `?ref=` are not touched. Tags are checked against the list at checkout.
- **Saved** in the order's own transaction behind a savepoint, so a problem never stops checkout or a payment link. Credited referrals read "Referral"; payment links, portal orders and site orders at a partner price with no tracked link read "Wholesale relationship".
- **Owner corrections** on the order page and the manual and bulk forms, audited as `sale_source.updated` in the same transaction.
- **ASID feed:** `sources` is added only when the request has `x-asid-accept: sources-1`; without it the output is unchanged. Example: `tests/fixtures/asid-feed.sources-1.json`. Splits run the Overview's own calculation on its own orders, so they add up to its totals. Sales from before 2026-12-17 22:00 UTC are one "older" amount ("not_recorded" by channel).
- **Waiting on the owner:** a checkout question, reminders for unknown sources. The `/accounts?ref=` issue is separate and was left alone.
- **Tests:** `tests/unit/sale-source*.test.ts`.

## Historical delivery archive (2026-12-23, migration 0034)

Built on branch `claude/historical-archive`, not released. Nothing was imported.

- **Tables:** `historical_imports` (who, when, counts, hashes, undone) and `historical_deliveries` (one row per sheet line). Only `src/lib/historical/archive.ts` reads or writes them, and a test fails if another file names them. No link to orders, stock, units, students or money. Orders near the same date in the dry run are information only and are never saved.
- **Switches, both off unless exactly `on`:** `HISTORICAL_IMPORT` (the import step under the dry run; every import action refuses without it) and `HISTORICAL_ARCHIVE_PORTAL` (`/partner-portal/archive`, also needs `PARTNER_PORTAL` and that partner's portal open). Undo and warranty confirmation work with the import switch off.
- **Import:** a clean dry run signs the exact cells it read (HMAC with `AUTH_SECRET`, 60 minutes, that admin). The preview checks it and signs what it showed. The import accepts only that, for that partner and row count, in one transaction. The same content again adds nothing. Undo removes the rows and keeps the import record. Nothing is written to `audit_logs`.
- **Dates:** the date added is 2026 (confirmed by the owner), a different written year blocks the file. A warranty end without a year that comes earlier in the year than the date added stays empty as "needs your confirmation", per row or all at once. A reading over 183 days later is left out of "all".
- **Pages:** `/admin/partners/archive` (filters, imports, undo, `?as=<partner id>` for the partner's look) and `/admin/partners/archive/preview` (invented rows, saves nothing).
- **Tests:** `tests/unit/historical-archive.test.ts`.

## Old delivery sheet dry run and ticket preview (2026-12-23, no migration)

- `/admin/partners/historical`: the owner drops a cleaned CSV per tab. `src/lib/historical/sheet.ts` accepts only the five approved headings, refuses anything that looks like a login, and never repeats the refused text. It runs in the browser first, then again on the server. The report is made in a read only database transaction and nothing is saved. There is no import.
- "Date Delivered" is shown as "Date Added to Sheet". The warranty end is kept as written and never worked out.
- `/admin/support/tickets`: Stage A of the ticket design. `src/lib/support/eligibility.ts` decides who a ticket belongs to from Discord ids and permissions. Only GET requests to Discord, nothing saved.
- The Support page warns at 45 of 50 channels and when tickets open outside the approved categories.
- The support bot now watches two categories (`support_servers.ticket_category_ids`). The minute cron only wakes for recent activity, so a newly added category is first read in the hourly sweep at minute 13.

## Partner portal release A to D (2026-12-22, no migration)

Aashir approved items A to D of the portal readiness audit (hub message 05375d31). The portal, ordering and emailed sign-in codes stay OFF; nobody was invited.

- **A. Copy all** on `/admin/inventory/<id>`: `copyAllStockSecrets` copies the open account's fields as labelled lines. Same admin check, same hourly limit (it counts once per field) and same audit action, `mode: "copy_all"`, field names only.
- **B. Unit details for members:** `/partner-portal/units/<slotId>`. `src/lib/portal/unit-access.ts` is the ONLY portal code that decrypts. One query requires: active member, approved partner with an open portal, own payment link order, order `paid`, handed over, stock assigned, not replaced. Everything else gives one same refusal. The audit row `unit.details_opened` (field names only) is written in the same transaction before anything is returned. 60 opens an hour per member. Values come only from the server action, never the page, table, CSV or preview, and hide after 5 minutes.
- **C. Owner tools with the portal off:** members, look and preview always show on the partner page. Opening one partner's portal still needs `PARTNER_PORTAL=on`; closing never does. The preview can't edit, pay, open details or send anything.
- **D. Commissions:** `resolveCredit` (`src/lib/orders/credit.ts`) decides credit at checkout. A price set by a partner's own pricing rule credits nobody, whatever code or link came with it. Retail prices are unchanged, including a partner who orders too few to reach a partner price. Payment links and portal orders never reach the commission code. Nothing historic was changed; on 2026-12-22 production had no order this would have affected.
- **Known, not changed:** a partner paying the RETAIL price with an affiliate's code is saved as a referral with their own partner id, so their own referral percentage (if one is set) is also written.
- **Verified:** full suite, `tests/unit/portal-unit-access.test.ts`, `tests/unit/wholesale-commission.test.ts` (real checkout and paid step); tests fail when the protections are removed; a local build with made-up data opened in Chrome with the portal off and on.

## Partner attribution (2026-12-19, no migration)

Aashir approved (msg ea6cb112) the deferred partner financial attribution correction. Read only; no revenue, settlement, payment, allocation or warranty change.

- **Rule:** an order counts for a partner only when the partner id is stored on the order: every wholesale payment link (`bulk_payment_links.partner_id`), and site orders with `orders.partner_id` (source `partner`, or any order whose buyer is the partner's own login = wholesale; other source `referral` = referred retail). Names and emails are never matched. Hand entries (`bulk_sales` without a link, `manual_orders`) carry no partner id and are never attributed.
- **Read model:** `src/lib/partners/attribution.ts` aggregates the canonical Orders rows (`allOrderRows`, which now also carries `partnerId`, `source`, `userId`). Paid = Orders group Paid; unpaid, expired, cancelled, needs a look (including a paid link with an open review) are shown apart. Refunded site orders add nothing (as in revenue). Demo and test buyers left out, as in revenue. Commission owed/paid out unchanged (accrued / paid).
- **Screens:** Partners list (Wholesale paid, Wholesale accounts, To deliver, Awaiting payment, Referred sales, Commission owed); partner detail (Wholesale purchases and Referred retail sales and commission sections; Site orders table gains Payment and plain source labels); `/admin/partners/review` "Older records to check", read only.
- **Reconciliation:** `npx tsx --env-file=.env.local scripts/reconcile-partner-attribution.ts [--review] [--json]` runs in a `SET TRANSACTION READ ONLY` transaction (checked, then rolled back), prints partner ids, counts and cents only, exits 0 on match, 1 on mismatch. It checks each partner against plain SQL on the order tables, and that paid link orders in revenue = partner paid + paid under review, with no duplicates.
- **Verified:** `tests/unit/partner-attribution.test.ts` (13 tests: link-only, mixed, refunds, unpaid/expired/cancelled/review, referrals and commissions, name-only partners, Overview and Finances totals and every table's row count unchanged, read-only transaction refuses writes, no names in output, dry run). Script run against a seeded local PGlite: RESULT OK.

## Owner-first admin, phase 1 (2026-12-19, no migration)

Aashir approved (via his AI) the usability audit's simplification. UI and read models only; no calculation, settlement, permission or schema change.

- **Menu** (`src/lib/admin/nav.ts`, `src/components/crm/app-nav.tsx`): Overview, Orders, Partners, Inventory, Finances, Support, More, one Ask (the `/admin/ask` page; the floating Ask AI widget is no longer rendered), one New menu (payment link, purchase order, supplier payment, partner; manual sale, bulk by hand, replacement under "Manual records"). Inventory has tabs Stock, Purchasing, Suppliers, Supplier finance; Orders has tabs All orders, Site order queue, Claims, Failed checkouts (`section-tabs.tsx`).
- **Overview** (`src/app/admin/page.tsx`, `src/lib/admin/dashboard.ts`): opens on Today from midnight New York time; This month, All time, Custom; old `7d`/`30d` links still parse. Windows are worked out on the server in NY days (`shopMidnight`, `parseMetricsRange` in `src/lib/admin/metrics-range.ts`), DST correct. Money is `overviewMoney`, the same `legacyTotals` + `newOrders`/`sumProfit`/`overviewProfit` composition the old page used. Position tiles and a "Needs you" queue (link payments in review, app payments, all unpaid links, accounts to deliver, stock to check, overdue POs, low stock, claims, escalated tickets, bot drafts, duplicate replacements, affiliate commissions, applications). Count-up baseline is still the rolling 24 hours.
- **Orders** (`src/lib/admin/orders-view.ts`, `src/app/admin/orders/all-orders.tsx`): one list of site orders, payment links, bulk by hand and manual sales; status groups Paid, Unpaid, Needs review, Closed; accounts left to deliver; search; Copy link on unpaid links. Never capped for unpaid, review or still to deliver. The old workbench is `/admin/orders?view=queue`, unchanged.
- **Moved, not removed:** reports to `/admin/finances`; manual and bulk entry forms, their Edit/Remove, the replacement form and list, and the duplicate replacement check to `/admin/records` (forms closed unless opened from New); payment link form also at `/admin/payment-links/new`. `/admin/operations` redirects to `/admin`. Daily Ops is "Daily Ops archive" under More, still editable.
- **Labels:** Legacy (typed), Reconciled, Contribution replaced in the UI by "as entered", "Costs confirmed", "Some costs estimated", "Profit before card fees and overhead". `basisLabel`/`profitStatus` are unchanged (Ask AI and tests use them). Method notes are word for word in a closed "How this is worked out". Inventory "Legacy, unverified" reads "Older stock, not checked".
- **Still to deliver:** site orders paid and not delivered (quantity minus delivered or replaced original accounts); link and hand orders: accounts minus delivered original slots; hand entries from before Dec 17 with no slots are "not tracked"; a manual sale with no slots has no count.
- **Verified:** `tests/unit/owner-dashboard.test.ts` (57 tests: NY midnight, both 2026 DST days and 2027 spring, month additivity, 205 unpaid links, paid/unpaid exclusion, status counts per type, Supplier finance payable, claims, support, commission and wholesale queue counts, menu links, Operations redirect). Full suite 233/233, typecheck clean, lint unchanged from base (4 errors, 3 warnings, all pre-existing), `next build` clean. Screens fetched and screenshotted on a local build with an embedded database and synthetic data. A local `next build` on PGlite needs `experimental.cpus: 1` (several workers cannot share `./.pglite`); this was set only for the local build and is not committed.

## Partner without an email (2026-12-18, needs migration 0027)

Aashir asked that Create partner work with a business name only, so an existing wholesale coach can be invoiced through a payment link without a login.

- **What it is:** Contact email on "Create partner" is optional. With no email it writes a partner row only (`partners.user_id` null): approved, no user, no placeholder email, no password, no referral code, no commission. The "I have confirmed this email with the partner" tick shows and is required only when an email is typed. Name duplicates are refused as before (case and spacing ignored), so several distinct name-only partners can exist but never two with the same name.
- **No access:** with no user there is nothing to sign in with, no partner pricing and no portal (all found through a user id). Referral credit needs a user (`partnerCanRefer`, `src/lib/partners/referral.ts`, used by both checkout referral paths). "Set commission" and "Settle commissions" are hidden on the partner page and `updatePartnerSettings` refuses a commission rate; `setPartnerPassword` refuses. Suspend and reinstate still work. The referral link line is replaced by a note.
- **Payment links:** it is in both Create payment link pickers and the flow is unchanged.
- **Add an email later:** "Add contact email" on the partner page (only shown when there is none). Email plus the same tick. Same checks as Create partner: any existing account (partner, customer, affiliate, staff, or an `ADMIN_EMAILS` address not yet signed in) is refused and never merged. It inserts one `partner` user and fills `user_id` on the same partner (guarded `where user_id is null`), audited `partner.contact_email_linked` with no email in the metadata. Payment links, bulk orders, events and revenue are untouched. After that the partner is exactly like one created with an email.
- **Also fixed:** `partnerVolumes` (Partners list and Ask AI) used `user_id not in (demo ids)`, which hides every null; it now keeps null-user partners. Create partner now also refuses an `ADMIN_EMAILS` address with no account yet.
- **Migration 0027:** `ALTER TABLE "partners" ALTER COLUMN "user_id" DROP NOT NULL;` Additive and safe under the old code. Apply it before the code goes live. Do not roll the code back once a name-only partner exists: the old partner page reads `partner.user.email` and would crash on it.
- **Verified:** `tests/unit/partner-no-email.test.ts` (11 tests, in-memory database, real admin gate, real report functions, pretend Blitz). Checkout referral uses `partnerCanRefer`, which is tested directly; no test drives `startCheckout` itself. Full suite 175/175, typecheck clean, `next build` on the embedded database clean. The forms were not clicked in a browser and a name-only partner page was not rendered (admin pages are dynamic, so the build does not render them).
- **Limit:** the duplicate name check is a read before the insert, with no database constraint, so two name-only creates of the same name submitted at the same instant could both pass.

## Create partner (2026-12-18, no migration)

Aashir asked for a way to add a wholesale partner without a public application, so he can send a payment link for an outstanding invoice.

- **What it is:** "Create partner" on Admin, Partners. Business or display name, contact email, and a tick that the admin confirmed the email with the partner. It writes the same user (role `partner`) and partner rows the application approval writes, `approved`, with no referral commission, no referral code, no password and no email sent. Audited as `partner.created_by_admin`. Code: `src/lib/partners/create.ts`, `createPartnerAction` in `src/actions/admin/partners.ts`, `src/components/admin/create-partner-form.tsx`.
- **Duplicates:** same email (any case or spacing) or same name (case and spacing ignored, suspended partners included) is refused with a link to the existing partner. An email already on a customer or affiliate account is refused with a link to that account and is never merged or promoted; a staff email is refused.
- **After:** the partner is in both Create payment link pickers at once; pricing rules and commission are set on the partner page as before. If the person later signs in at `/login` with that email they are an approved partner, exactly as an approved applicant would be.
- **Verified:** `tests/unit/create-partner.test.ts` (8 tests, in-memory database, the real admin gate with a pretend session). The form was not clicked in a browser and no build was run.

## Wholesale payment links, phase 1 (2026-12-18, needs migration 0026)

Aashir asked for payment links made in the CRM for partner bulk sales, so a coach sale no longer needs a link made in Blitz plus a hand-entered bulk order.

- **What it is:** "Create payment link" on Overview (Bulk orders to coaches) and on a partner's page. Approved partner, product, quantity, negotiated unit price, optional buyer email, how long the link stays open. It makes the bulk order (`bulk_sales`) at once with `payment_status = 'unpaid'`, its account slots, and a private page at `/pay/w/<token>` that leads to a Blitz checkout for the exact total. No site order, no promo, no affiliate, no commission. Nothing is emailed: the admin copies the link.
- **One record:** the bulk order is the sale. Link details are in `bulk_payment_links` (1:1), every Blitz checkout opened for it in `bulk_payment_attempts` (never overwritten), and its history in `bulk_payment_events`. A unique index allows one `paid` event per bulk order.
- **Payment status:** `unpaid`, `paid`, `expired`, `cancelled`, `payment_review`. `payment_status` is null on hand-entered bulk orders, which count exactly as before. Only null and `paid` count (`src/lib/wholesale/counted.ts`, used by `bulkSalesSummary`, `newOrders`, the reconciliation list and Ask AI). On payment `sold_at` becomes the paid moment.
- **Settling** (`src/lib/wholesale/store.ts`): proof is only Blitz's status endpoint for a checkout id on file, PAID, exact total, USD, while the order is unpaid and inside its window. Triggers: the return route, the signed webhook, the hourly Blitz cron, and "Check payment". Wrong amount or currency, a payment after expiry or cancel, or a second payment go to payment review and are never counted on their own. Accept payment (late exact payments only) asks Blitz again; Close review needs a note.
- **Blitz:** the same two calls the site uses (`POST /api/commerce/integration/checkout`, `GET /api/commerce/checkout/orders/:id/status`), same fields. Blitz's docs show no cancel or expire call for a checkout and no buyer email field, so expiry and cancel are ours, and a late payment can still arrive (it lands in review). It needs a saved Blitz key only; the site's card checkout switch is not involved. No new Blitz dashboard setup, as long as the existing webhook endpoint is subscribed to `checkout.completed` (it already is for site orders).
- **Stock:** Assign works on an unpaid link order (held stock). Mark delivered and Replace are refused in `src/lib/inventory/slots.ts` until it is paid. The one exception is "Record a unit already delivered" (date, reason, tick), written to the ledger and audit log in the same transaction; payment never moves that date. Cancel returns held, undelivered stock; expiry moves nothing. Supplier finance shows held stock on its own line instead of in stock cost on orders.
- **Locked:** Edit and Remove are refused on link orders, and slots can't exceed the quantity.
- **Pay button:** `POST /pay/w/<token>/checkout` (opening the page is a read only). It asks Blitz about the checkouts on file first: a payment already there is settled instead of opening another checkout, and a checkout that died at Blitz (expired, cancelled, failed) is replaced by a new one under a new idempotency key (`...n2`), so the link stays payable for its whole window.
- **Verified:** `tests/unit/wholesale-links.test.ts` (22 tests, 206 recorded checks, pretend Blitz, in-memory database, real report functions, the real webhook, pay routes and create action). The pages were fetched from a local build on the embedded database; the forms were not clicked in a browser, and nothing was run against Blitz or production.
- **Deploy order:** apply migration 0026 before the code goes live. The new code reads `bulk_sales.payment_status` wherever bulk orders are read (Overview, Supplier finance, Ask AI), so those break until the column exists. The migration is additive and safe under the old code.
- **Check on the first real payment:** Blitz's status must return `currency: "USD"`. Settlement requires it exactly (the site flow tolerates a blank currency); a blank one sends the payment to payment review ("no currency named"), where Accept payment can count it, so nothing is lost but every payment would need a click. Also unproven against real Blitz: which statuses a dead checkout reports, and whether a same-key retry returns a usable checkout address.
- **Not done / limits:** no real Blitz sandbox run (no sandbox key here). The concurrency checks ran on a single-connection database. Blitz's status has no paid time, so the paid date is when we confirmed it. A unit handed over on an order that is later cancelled is not written off automatically. Rolling the code back after link orders exist would make older code count unpaid ones, so cancel open links first.

## Admin CRM remodel (2026-12-02)

- **Look** (PR #48): the admin uses the CRM look (azure on cool paper / graphite, Bricolage + JetBrains Mono, centred top menu with Ask in the middle, centred headers and stat cards, light/dark switch). It applies only while `<body>` has `.crm`, set by `src/app/admin/layout.tsx` (`CrmBody` + a pre-paint script, `src/components/crm/*`). The `dark:` variant is `:is(.dark *):not(.crm-light *)` so the admin can be light while `<html>` stays dark for the storefront. Storefront unchanged (checked).
- **Admin PWA:** `public/admin-sw.js` no longer has a fetch handler (it broke sign-in redirects and form posts in the home-screen app). Manifest name "ACCSHOPP CRM". The registrar forces an update check.
- **Ask AI** (PR #49): `/admin/ask` + chat button on every admin page. `src/lib/ai/ask.ts`: Claude Sonnet 5.5 with 15 fixed read-only lookups (orders, customers, affiliates, partners, claims, stock counts, daily ops, promo codes, suppliers). Never reads credentials, stock-account ciphertext or supplier access tokens. Revenue/profit reuse `reporting.ts`. Server action `src/actions/admin/ask.ts` (requireAdmin, daily cap `ASSISTANT_DAILY_LIMIT` default 300, logs to `assistant_log`). Every call metered in `ai_usage` (migration 0017). `ANTHROPIC_API_KEY` set in Vercel production (the owner's key, sensitive) and `.env.local`.
- **Operations** (PR #50): `/admin/operations`, everything needing attention, from the same queues as Orders/Claims/Affiliates/Daily Ops.
- **AI Discord support bot** (PR #51, live, **mode off**): Discord app "ACCSHOPP Support" (id 1577873433071456327, owner's Discord account), in Millie's server "Shop Secrets" (guild 1536107094133055581; Millie consented 2026-12-03). `DISCORD_BOT_TOKEN` in Vercel production (sensitive) + `.env.local`. Vercel Cron `/api/cron/support` every minute (`src/lib/support/poll.ts`): reads only channels under the ticket categories picked in `/admin/support/settings`, only while the server mode is draft/auto. Sonnet 5.5 via structured outputs (`messages.parse` + zod; forced tool_choice 400s on this model). Refund/replacement/payment/account_access always escalate, never auto-send; any non-opener human or a team role pauses the AI on that ticket. Text redacted before storage (`redact.ts`), screenshots read once, never stored. Pages: `/admin/support` (mode, drafts to approve, tickets, metrics), `/support/[id]`, `/support/knowledge` (only approved entries reach the AI; edits and closed tickets become pending lessons), `/support/settings`. Migration 0018. Daily cap `SUPPORT_BOT_DAILY_LIMIT` (400). Millie's login/warm-up guide imported as pending knowledge.
- **Bot setup (2026-12-04):** role given; the role also opens Millie's "1-1 Coaching" category (39 channels), which the bot never reads (allowlist). Server configured: category "TikTok Account Support" only, prefix `ticket-` (PR #52, migration 0019), team roles CEO, Moderator, Tiktok Account Support, Shop Secrets Coach. 42 open account tickets. **Mode still off** (owner: do not reply yet). Next: Aashir adds knowledge, owner switches to Drafts.
- **Owner admin login:** aatirsiddiqui1@gmail.com is an admin (set via the owner's clipboard script).
- **Known:** the partner applications form receives bot spam (random-letter names). Vercel preview builds fail on every PR because preview has no env vars (production only). `src/lib/env.ts` hard-codes a default VAPID private key (pre-existing).

## Support bot hands off instead of going silent (2026-12-12)

- Aashir reported that the Discord bot "stops responding after one message". Cause: in auto mode, when the bot decided to escalate (an account_access or other ALWAYS_HUMAN category, low confidence, or a reply touching a login), it paused the ticket and left its draft pending approval, so the student heard nothing until Aashir got there (2.5h in ticket-adrifer3).
- Fix (`src/lib/support/poll.ts`, 41f2cc9): in auto mode, whenever the bot can't send its own answer, it posts the fixed `HANDOFF_MESSAGE` ("...I've passed it to Aashir. He'll reach out to you right here as soon as he can."), marks the ticket escalated and paused, and pushes the admins "Ticket needs you". Draft mode is unchanged.
- Verified: tsc clean, vitest 43/43, eslint clean, deploy `accshop-bhyg046ae` Ready. It hasn't been seen firing on a real ticket yet.
- Discord DM alerts (dff98fe, deploy `accshop-qnly41hvn`): `dmUser` in `discord.ts`. `alertTeam` in poll.ts DMs every id in `SUPPORT_ALERT_DISCORD_USER_IDS` (default Aashir, 466809026550693889) on "Needs you" / "Reply to approve" with the summary and a ticket link, and once when the bot first replies in a ticket. A failed DM is logged in report.errors and never stops the sweep. A setup DM to Aashir was delivered 2026-12-12. Aashir's only admin push subscription is from 2026-08-20 (an older device); we told him to turn notifications on from /admin on his phone.
- Open: we asked Aashir whether he wants the "bot started helping" DMs or only "needs you". If only the latter, remove the `canAuto && !ticket.firstReplyAt` alert in poll.ts.
- Open: the knowledge has no email-login answer. In today's tickets, students tried to log in to Outlook; Aashir's fix was "log in to TikTok with the email, open the code link, scroll down for the code, don't log in to Outlook". We've asked Aashir (portal, 2026-12-12) about email login, a code link with no code, wrong password or "account doesn't exist", what must always go to him, and whether the bot should try steps first. Add his answers as approved knowledge, and consider narrowing `ALWAYS_HUMAN` (account_access is always escalated today).

## Admin: edit, delete, move site orders to bulk (2026-12-11)

Aashir asked to edit or delete site orders and move them into bulk orders. The order page (`/admin/orders/<code>`) now has a **Manage order** card, shown on paid and refunded orders only. Unpaid ones keep Remove on Awaiting payment, because an open card checkout can still be paid.
- **Edit** (paid only) changes accounts, amount paid and paid day. Logic is in `src/lib/orders/admin-edits.ts` `applyOrderEdit`:
  - account rows (deliverables) are added or removed to match, and it refuses to drop below accounts already sent;
  - a single payment row follows the new total;
  - unpaid partner and affiliate commissions are recomputed;
  - the paid moment is kept unless the day changes.
- **Delete** removes the order plus its payments, commissions, warranty claims and accounts in one transaction. Inventory accounts handed out stay `used`; only their link is cleared.
- **Move to bulk orders** creates the bulk order (prefilled: customer, accounts, revenue, revenue minus cost) and deletes the site order in the same transaction, so the sale counts once.
- Delete, move and edit are refused when a commission on the order was already paid out.
- Every change is audited (`order.edited`, `order.deleted`, `order.moved_to_bulk`).
- Verified: `tests/unit/order-admin-edits.test.ts` covers delete, move, the paid-out block, and editing up and down against all migrations on PGlite (43/43). tsc, lint and build are clean. The dialogs were not clicked through in a browser.

## Crons no longer keep Neon awake (2026-12-11)

- **Why:** Neon suspends after 5 idle minutes and bills while awake. The support cron read `support_servers` every minute and the Blitz cron read `payment_settings` every 5 minutes, so the DB never slept.
- **Support cron** (`/api/cron/support`, still every minute): asks Discord first (`src/lib/support/gate.ts`). It only touches the DB when a ticket channel was created or written in during the last 3 minutes, or on the hourly full sweep at :13/:14 UTC. Ticket channels are recognised without the DB by their permissions: a text channel with an overwrite that lets the bot or one of its roles see it (the ticket tool adds the "Tiktok Account Support" role, which the bot holds). Checked live: exactly the same 44 channels as the DB filter (category + `ticket-` prefix), none missing, none extra; public chat does not count. Fails open (any Discord error runs the poll) except a rejected token. Missed runs lose nothing: the poller reads each ticket from its stored `lastMessageId` cursor, so the next active minute or the hourly sweep catches up. Things that never move a channel's last message (deleted tickets being marked resolved, answers held back by the 6-per-run cap, a failed AI decision, lessons) now wait for the next activity or the hourly sweep.
- **Blitz cron:** hourly at `13 * * * *`. Safety net only; the return page and the signed webhook (`has_webhook_secret` true) mark card orders paid. Expire-zelle unchanged (daily).
- **Fixed 2026-12-11 (d79a7ee):** `sweepServer` used to process only the first 40 ticket channels in Discord's order (44 existed, so the newest were skipped). It now sorts by latest activity, newest first, caps at 150 and stops after 45 s, so only the quietest tickets can wait for the next run. A single ticket with more than 100 new messages still needs one run per 100.

## Blockers before real customers can use it

These are **"drop in the key"** items — infra is wired, just add values in Vercel → Settings → Environment Variables, then redeploy (`vercel --prod`).

1. **`RESEND_API_KEY`** + **`EMAIL_FROM`** — REQUIRED FOR LOGIN. Without it, magic-link sign-in emails print to Vercel function logs instead of sending, so no one (including admin) can actually sign in on production. Use a verified sending domain in `EMAIL_FROM`.
2. **`CASHAPP_PAY_URL`** — the owner's Cash App link (e.g. `https://cash.app/$cashtag`). PayPal and Venmo links are already baked in as defaults (`src/lib/env.ts`); Cash App is the only one still missing, and that option stays hidden at checkout until it's set.
3. **`STRIPE_SECRET_KEY`** + **`STRIPE_WEBHOOK_SECRET`** — only needed to bring card checkout back. Register the webhook at `https://accshop-six.vercel.app/api/webhooks/stripe` for events: `checkout.session.completed`, `checkout.session.expired`, `charge.refunded`. Note: Stripe's ToS restricts social-account sales — the app rails and Zelle are the independent fallbacks.
4. **`ZELLE_RECIPIENT_NAME`** + **`ZELLE_RECIPIENT_HANDLE`** — real Zelle details shown on the payment-instructions page.

Push alerts no longer need a Vercel env var step — `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` (`src/lib/env.ts`) now default to a baked-in key pair, so the "Enable alerts" button in the admin panel works immediately; just tap it in the admin panel on your phone (works best after adding the admin panel to your home screen). Set your own pair in Vercel only if you need to invalidate existing subscriptions.

## Env vars already set in Vercel (production)

`DATABASE_URL` (Neon pooled), `AUTH_SECRET`, `CREDENTIAL_KEY_V1`, `ADMIN_EMAILS` (elysiumventuresgroup@gmail.com), `CRON_SECRET`, `APP_URL` (https://accshop-six.vercel.app).

> ⚠️ `CREDENTIAL_KEY_V1` encrypts delivered account credentials. Store a backup copy in a password manager — losing it makes undelivered credentials unrecoverable.

## Pre-launch content cleanup (recommended)

- **Demo data is in the live DB:** "Demo Customer", "Azam (Demo Partner)", demo orders in every pipeline state, and 3 `[SAMPLE]` testimonials (these render publicly on the homepage/testimonials page). Replace the testimonials with real quotes in Admin → Testimonials, and wipe the demo customers/orders for a clean slate + accurate reporting numbers.
- Currently one product tier ("100K"). New tiers = new rows in `products`, no code changes.

## Local development

```bash
npm install
# .env.local currently points DATABASE_URL at the live Neon DB.
# For isolated local work, set DATABASE_URL=pglite (embedded, no install) instead.
npm run db:migrate   # apply schema
npm run db:seed      # sample product, testimonials, admin, demo orders
npm run dev
```

Without `RESEND_API_KEY`, magic-link login links print to the terminal — that's how you sign in locally.

Scripts: `npm test` (unit), `npm run typecheck`, `npm run db:generate|migrate|push|seed`.
`scripts/verify-flows.ts` exercises the full order lifecycle (run with dev server stopped — PGlite is single-process).

## Architecture notes (non-obvious)

- **Dev DB is embedded PGlite** (`./.pglite`); prod is Neon. `@electric-sql/pglite` is in `serverExternalPackages` (next.config.ts) or its WASM fails to load. PGlite is single-process — stop the dev server before running seed/verify scripts.
- **Credentials** are AES-256-GCM encrypted with AAD = deliverableId (`src/lib/crypto/credentials.ts`). Delivery is by email (`emailAccountToCustomer` in `src/actions/admin/credentials.ts`), which decrypts and sends the plaintext to the buyer, then marks the order delivered. A legacy dashboard reveal-once flow (`UPDATE ... WHERE reveal_locked=false RETURNING`) still exists for in-flight orders started before the switch to email delivery; admin can unlock a re-reveal there (audited).
- **Every payment rail converges on `markOrderPaid()`** (`src/lib/payments/mark-paid.ts`). The Stripe webhook is the sole paid-authority for card orders (idempotent via `webhook_events`); Zelle, PayPal, Venmo, and Cash App are admin-confirmed from the Orders workbench. Rail links/labels live in `src/lib/payments/app-rails.ts`. Referral commission accrues only for `source='referral'`, never wholesale partner buys.
- **Payment layer is an interface** (`src/lib/payments/provider.ts`) so a replacement processor is a one-file swap; all order/margin/commission state lives in our DB, so a Stripe freeze never freezes the business.
- **Warranty (30-day) is derived** from `deliveredAt`, never stored (`src/lib/orders/status.ts`).
- **Auth:** Auth.js v5 magic-link, DB sessions. `requireAdmin()` 404s non-admins (doesn't advertise the panel). `ADMIN_EMAILS` auto-promotes to admin on sign-in. Cheap redirect in `src/proxy.ts` (Next 16 renamed middleware → proxy); authoritative checks are server-side in every page/action.
- **Affiliate links** (`src/lib/affiliate-ref.ts`): each affiliate's permanent link is `/r/CODE`. It sets the `acc_aff` cookie for 400 days (the browser maximum), and `src/proxy.ts` also tags any page opened with `?code=` by redirecting to the same URL without it, because `/accounts` redirects on its own and would drop a cookie set on `next()`. Checkout pre-fills the code from the cookie, and `startCheckout` falls back to it when no code is typed (typed code wins). Same-device only: a buyer who opens the link on a phone and buys on a laptop is not tagged.
- Brand tokens (dark + champagne gold) live in `src/app/globals.css` — swap there to rebrand.

## Key files

- `src/lib/db/schema.ts` — entire data model
- `src/lib/crypto/credentials.ts` — encryption + reveal-once
- `src/lib/payments/{provider,stripe,mark-paid}.ts` — payment abstraction + shared paid-transition
- `src/app/api/webhooks/stripe/route.ts` — Stripe paid-authority
- `src/lib/auth.ts` — Auth.js config, admin bootstrap
- `README.md` — setup + deploy detail
