# Roomsville

Booking platform for hotels, shortlets, guest houses and hostels: a public site where guests search, hold rooms, pay and
review, plus a staff/admin panel. It started as a single-property staff dashboard and
is being grown stage by stage, following the RoomQuest build plan (see "Build plan").

## Stack

- React 19 + TypeScript (strict) + Vite, Tailwind CSS 4 via `@tailwindcss/vite`.
- TanStack Router (code-based routes in `src/router.tsx`) and TanStack Query
  (`queryOptions` + `useSuspenseQuery`; mutations invalidate the keys they change).
- Own UI kit in `src/components/ui.tsx` (no shadcn). lucide-react icons.
- Supabase: Postgres, Auth, Storage, Realtime, Edge Functions (Hono on Deno).
- Outside services: Paystack (payments), Resend (email), Google Places (addresses).

Commands: `npm run dev` (port 5173), `npm run typecheck`, `npm run build`.

## Demo mode is a first-class backend

Every feature must work with **no env vars set**. `src/lib/api.ts` exposes one `Api`
interface with two implementations: a localStorage backend (seeded, with simulated
latency) and Supabase. New features add to both. Outside services follow the same
pattern: the real integration runs when its keys exist, and demo mode simulates it
(Paystack test popup → simulated success/failure, Resend → logged email, Places →
plain text input). Never block a page because a key is missing.

## Rules

### Database
- Every schema change is a NEW file `supabase/migrations/YYYYMMDDHHMMSS_description.sql`
  (UTC timestamp). Never edit a migration once it has been committed.
  Baseline: `20261204062252_core_schema.sql`. `supabase/legacy/` holds the old
  single-property schema for reference only; nothing runs it.
- Every new table ships, in the same migration, with: RLS enabled, at least one
  policy, and explicit `GRANT`s for `anon`, `authenticated` and `service_role`.
- Every new `public` function is an API endpoint (PostgREST exposes it). Grant `execute` explicitly
  to the roles that may call it; server-only functions get `service_role` only. Since Stage 10b new
  public functions are not executable by `anon`/`authenticated` by default, and `db:test` fails if a
  function outside its guest list is (`GUEST_FUNCTIONS`). Run `db:test -- --url …` against the local
  stack too: it has Supabase's real default privileges.
- Business rules that must hold under concurrency (no overlapping bookings, holds,
  availability, totals) live in Postgres: constraints, RPCs, triggers. The client
  never computes availability from a stored counter.
- Prices are computed in one place: Postgres (`app.price_parts`, `app.service_line_total`,
  `quote_stay`, the `price_booking` triggers). `src/lib/pricing.ts` mirrors them for instant display
  and demo mode; change both together and keep `npm run pricing:test` and `npm run api:test` green.
  Never trust a total, unit price or rate sent by a client.
- Holds: Reserve goes through `create_hold` / `get_payment_hold` / `release_hold` (status 1 +
  `hold_group`, `client_id`, `hold_expires_at`; duration `app_config.hold_minutes`). Never extend or
  revive a hold from the client, and never count an expired hold as taken: use `app.room_is_free`.
  The browser id is `browserClientId()` (`lib/hold.ts`); release toasts go through `announceReleased`.
- Checkout goes through `complete_checkout` (the only way a hold becomes a booking) and confirmations
  through `find_booking` (reference + email, or the guest's own account). Never require an address to
  book, never put the guest's email in a URL, and map each failure to its own message (see `describe`
  in `routes/public/book.tsx`).
- Money is in the hotel's own `currency` (format with `money`/`moneyExact`/`moneyTotals` from
  `lib/utils.ts`; never add amounts in different currencies). Pay now goes `start_payment` → Paystack
  → `confirm_paid_hold` (service role only, from verify or the webhook); never confirm a payment from
  the client's word, except simulated attempts while the server itself is in simulated mode.
  `payment_transactions` is append-only: correct it with a new row (refund), never an update.
- Cancelling goes through `cancel_booking` (guest) or the desk status change; the bookings trigger
  queues refunds (`refunds`, never more than was paid) and emails (`email_outbox`). Only the Edge
  Function moves them on (`claim_refunds`/`update_refund`, `claim_emails`/`finish_email`); a guest
  never chooses their refund. Email links never carry the guest's email.
- The guest area (Stage 11) shows only bookings linked to the account (`user_id`), never ones matched by
  email. Saved cards come only from verified payments (`save_payment_method`, service role); the
  browser never reads `authorization_code`/`signature` (column grants) and never types card numbers.
  An upcoming stay blocks deleting an account (`RVU01`); bookings outlive the account, unlinked by
  `app.unlink_bookings` (foreign keys fire in creation order, which a `pg_dump` restore changes: never rely on it).
- Reviews (Stage 12): only the guest of a checked-out stay, once per stay (`hold_group`). New and edited
  reviews are `pending`; staff of the hotel (`app.manages_hotel`) approve or hide them, never edit the words;
  guests never set a status (trigger). Public reads and ratings (`hotels_full`) use approved reviews only.
- Notifications (Stage 13): create them in Postgres with `app.notify` / `app.notify_staff` (dedupe key, a
  `source` tag like `db:bookings.confirmed` or `job:holds.sweep`); never insert them from the client. Staff
  get only events for hotels they manage that `staff_notification_settings` leaves on. Pages that already
  told the person rely on `suppress_toast`; the client delivers through `NotificationProvider` (`lib/notifications.tsx`).
- Desk operations (Stage 14a): staff book through `admin_create_booking` (pay at hotel, priced by Postgres,
  refuses taken, blocked, switched-off or maintenance rooms) and record money taken at the desk through
  `admin_record_payment` (a new `payment_transactions` row, `provider = 'desk'`, never more than is owed).
  Status history is written only by the `log_booking_status` trigger; `created_by`/`updated_by` only by
  `app.stamp_audit` (never set them from the client). Blocks go in `room_blocks` (refused over a live
  booking or hold, `RVR02`); staff edit guests through `admin_update_guest` (never the email).
- Staff and settings (Stage 14b): staff are added through the Edge Function (`POST /admin/staff`: invite or
  existing account, marked `staff` in app_metadata, then `admin_set_staff`); never make a guest account staff
  (`RVS01`), never change your own role (`RVS02`), always keep a main admin (`RVS03`). Earnings come from
  `admin_earnings` (security invoker, per currency, by confirmation date); never add currencies together.
  Platform settings are `app_config` keys (allowed values checked by a constraint); `online_payments = off`
  refuses new payment attempts (`RVP04`) and `/config` then offers no online payment.
- Brand and content (Stage 15): only the main admin edits `site_settings`, `cms_pages`, `blog_*` and the
  `brand-assets` bucket (PNG/JPEG/WebP/AVIF, no SVG). Postgres refuses unreadable brand colours (`RVW01`),
  unsafe promo/footer links (`RVW02`, mirrored by `hrefOk` in `lib/cms-api.ts`), malformed blocks (`RVW03`)
  and deleting or re-slugging built-in pages (`RVW04`). Contact messages go only through `submit_enquiry`
  (rate limit `RVE01`, honeypot `website`), which notifies staff; staff change only an enquiry's status.
  Public CMS reads are `no-cache` with a 6 s browser timeout, and every public page falls back to
  `lib/site-defaults.ts` through `useSite()`; keep that file in step with the migration's seed content.
- Tenancy (Stage 18): every hotel (a "property" on screen) belongs to an organization (`hotels.organization_id`);
  `hotels.status` (pending | active | suspended) is kept in step with `is_active` by the `hotel_tenancy` trigger, and
  only the super admin changes it or moves a hotel. `room_types`, `rooms`, `services` and `bookings` carry
  `organization_id`, filled from the hotel by `app.fill_organization_id`: never set it from the client, and never
  add a second foreign key to `hotels` (PostgREST embeds then fail with PGRST201). Staff belong to organizations
  through `memberships` (owner | manager | front_desk), optionally limited to some properties by
  `membership_hotels`; moving people into memberships must never widen what they could see. The super admin is the
  main admin (`app.is_super_admin()`); check membership with `app.is_member(org, roles)`. Every Stage 18 migration
  has a rollback script in `supabase/rollbacks/`, tested up → down → up on the local stack with existing data.
  Isolation (18.2): `app.manages_hotel` = super admin, or staff with a membership covering the hotel
  (`all_properties` or a `membership_hotels` row); `app.user_manages_hotel(user, hotel)` is the same rule for
  server code (notification recipients). Staff sessions see only their own hotels, even in the public catalogue
  (`app.public_reader()`).
  Roles (18.3): `app.user_hotel_role(user, hotel)` gives owner | manager | front_desk (the super admin counts as owner).
  Catalogue writes (hotel, room types, prices, rooms, services, photos, settings, amenities, blocks, review moderation)
  use `app.edits_hotel` (owner or manager); bookings, desk bookings, payments and guests stay on `app.manages_hotel`;
  `admin_earnings` refuses front desk. The team is memberships: owners (`app.owns_organization`) use `admin_set_member` /
  `admin_remove_member`; every organization keeps an owner (`RVS04`); `admin_set_staff` only makes or unmakes main admins;
  `admin_hotels` is no longer written. The dashboard hides what a role can't do with `useStaffPermissions()` (`lib/permissions.ts`).
  Owner signup (18.4): `/signup` → `POST /signup/owner` → Supabase Auth sign-up with `signup: 'owner'` metadata; triggers on
  `auth.users` create the organization, the pending property, the owner membership and the staff row in the same transaction
  (refused whole on a bad address). Email confirmation is on (also locally: tests confirm through the admin API). Property
  addresses are 3–63 chars and never a reserved word (`app.reserved_slugs()`, `RVO01`; taken `RVO02`), mirrored in
  `lib/signup-api.ts`. A production build carries no built-in demo password (`lib/supabase.ts`).
  Setup wizard (18.5): a hotel inserted as `pending` gets a `hotel_setup` row (step 1–6, `submitted_at`); the wizard
  (`/dashboard/hotels/$hotelId/setup`) reuses the hotel page's cards. What is missing comes from `app.setup_problems`
  (mirrored by the demo in `content-api.ts`); `submit_hotel_for_review` refuses an unfinished property (`RVO03`) or a live
  one (`RVO04`), sets `submitted_at` and notifies main admins (`property_submitted`). Submitting never makes it bookable.
  Addresses (18.6): `lib/tenant.ts` is the one resolver (`site.kind`: single | marketing | app | admin | property | unknown).
  No `VITE_ROOT_DOMAIN` = single-tenant, everything on one site as before. With it: the root is the marketing placeholder,
  `app.`/`admin.` the staff area, `{slug}.` that property's booking site only (gated by `site_status` → 404 / coming soon /
  paused). The catalogue of every property (`/hotels`, compare, wishlist) is on a single site and the root domain (the marketplace). Route guards move
  staff and guest pages to their own address (`hrefOn`); never hard-code another address. The server mirrors it with
  `ROOT_DOMAIN` (subdomain CORS, booking emails → `{slug}.`, staff emails → `app.`). Owner sign-up is the `owner_signup`
  setting (main admin); off, Postgres refuses owner accounts (`RVO05`). `npm run tenant:test` checks the resolver.
  Property site: `{slug}.` is that hotel's own booking site (home = its hotel page, never the marketing page). `site_status`
  also gives `hotels.logo_url` (https, set on the hotel's Details card) and the organization's live `properties`;
  `usePropertySite()` (`lib/property-site.ts`) feeds `useSite()` (hotel name and logo, no promo), the nav (several →
  Hotels, one → Rooms) and its own footer. It has its own pages `/rooms`, `/about` (the hotel's, not the CMS page), `/reviews` and `/location` (`/contact` goes there); the home page previews them. `site.hotelPages`: the hotels list, compare and wishlist serve
  the organization's hotels there, and sister hotels' pages stay on the site. No Roomsville branding or links off the
  site there. Locally `{slug}.localhost` opens the property even with no root domain. A logo is a link or an uploaded
  file, never both (`hotels.logo_path` = `{hotel}/logo/<uuid>.<ext>` in `room-images`, `POST`/`DELETE /admin/hotels/:id/logo`);
  the server turns the path into an address (`logoAddress`) and never sends the path to the public site.
  Pay at the hotel: online checkout without a card is a request (`payment_method = 'pay_at_hotel'`, the hotel's `accept_pay_at_hotel` switch):
  pending (status 1, no `hold_expires_at`, `confirm_by` set; `app.awaiting_hotel`) and it holds the room. Staff call the guest (To confirm tab,
  `CallGuest.tsx`: Call, WhatsApp, Confirm, Release), and rooms booked together move together (`follow_request_group`). Confirming sets
  `confirmed_at`, never paid. `release_unconfirmed_bookings` (service role, run with the queue and the jobs) cancels it at `confirm_by`
  (24 hours, or 2 when arriving that day; UTC) with `cancelled_by = 'system'` and tells both sides. Limits, in `complete_checkout` (`RVQ01`, 409;
  mirrored by `PAY_LATER` in `lib/utils.ts`): 2 rooms, 7 nights, 2 open unpaid bookings per hotel for the same email, phone, browser or account.
  Emails: `booking_received` (guest) and `booking_to_confirm` (the hotel's staff). A pending row is a live hold only when `hold_expires_at` is set.
  Manual bank transfer is no longer offered; older `bank_transfer` bookings can still be confirmed (`BankTransfer.tsx` is only for them). In naira, Paystack checkout can also offer Pay with Transfer (a one-time account number,
  confirmed by the same `charge.success` webhook; only cards are ever saved). Never pass
  `channels` to Paystack: one the account hasn't enabled fails the whole payment; the merchant switches methods on in Paystack. Desk
  bookings stay `pay_at_hotel`. Hotels' social links are `hotels.*_url` (https only), edited on the Details card, shown in the site footer.
  Confirming a transfer makes it paid (`record_transfer_payment`: a `desk`/`transfer` ledger row for what is owed) and the confirmation
  email becomes a receipt; booking emails are sent under the hotel's name (`emailFromHotel`). Every desk move reaches the guest
  (`booking_updated`; check-out → `stay_completed`, asking for a review); staff confirm a status change in a prompt (`StatusChange.tsx`).
  `complete_past_stays` (service role; scheduled jobs and the guest's bookings read) checks out confirmed stays the day after check-out.
  Reviews carry `room_type_id` (from the booking's room, never the client): rooms show their own rating, 5.0 "New" until one is approved,
  and staff filter reviews by room. Each hotel's site words and photos live in `hotel_site_content` (known keys only, `app.site_content_ok`;
  photos https or `{hotel}/site/<uuid>.<ext>`), edited by owners and managers on the hotel's Website card; empty fields keep the defaults.
  Saving deletes uploaded site photos nothing uses any more (removed by that save, or never saved and over a day old).
  The Website card's Colours tab sets the hotel site's main colour (`brand_color`, optional `brand_color_dark` in
  `hotel_site_content`): white text needs 3:1 on it, the dark one 3:1 on `#141a26` too (Postgres, server and
  `hotelColourProblem` in `lib/site-content-api.ts` agree). `GET /site/:slug` sends them; `brandTokens.setHotel` applies them on
  that address only. `admin.<root>` signs in super admins only: any other staff account is signed straight out there and sent to `app.<root>/admin/login?moved=1`.
  Website managers (`org_role` `website`): only the property's own site (`hotel_site_content`, `{hotel}/site/` photos) through
  `app.edits_site`; they read the hotel row (`app.works_on_hotel`) and nothing else. `app.manages_hotel` / `user_manages_hotel` mean
  owner, manager or front desk, so bookings, guests, payments and notifications leave them out. The server lets them through only with
  `requireManagedHotel(..., { site: true })`; the dashboard shows them the Hotels list and each hotel's Website and widget cards.
  Emails go through `emailLayout` (Edge Function): booking emails carry the hotel's name, logo and site colour with "Powered by
  Roomsville"; trial and demo emails are Roomsville's. Supabase Auth's own emails use `supabase/templates/` (pasted in the dashboard).
  Manage link (18.7): every booking email carries `{property site}/manage#k=<token>`; the token (64 hex) is made by
  `issue_booking_link` (service role, when the Edge Function sends the email) and stored only as a SHA-256 hash in
  `booking_links` (expires 30 days after check-out). The page keeps it out of the address bar and sends it in a request
  body (`POST /bookings/manage`, `/bookings/manage/cancel` → `booking_by_link`, `cancel_booking_by_link`; 404 unknown,
  410 expired `RVT01`). Guest cancels share `app.guest_cancel`. Never put a token in a server URL or log it.
  Super-admin panel (18.8): `/dashboard/platform` (main admin only; `admin.<root>` opens on it and sends other staff to `app.`).
  Property status moves only through `admin_set_property_status` (approve a submitted, finished property `RVO07`/`RVO03`;
  suspend a live one with a reason; reactivate; anything else `RVO06`), which tells the organization's owners
  (`property_approved` / `property_suspended` / `property_reactivated`). Every status change, the Active switch included,
  is logged by a trigger in `property_status_events` (never written by hand). Panel data is `admin_platform_overview`
  (counts only, no money); `lib/platform-api.ts` mirrors it in demo mode (`roomsville:demo-organizations`).
  Branches and home (18.9): owners add more properties through `create_property` (`POST /admin/properties`; owner of the
  organization or super admin; pending with its own wizard; at most 5 unsubmitted `RVO08`; names are unique on Roomsville `RVO09`).
  The root domain's home is the marketing page (`routes/marketing.tsx`); a single site (no root domain) shows it while
  `owner_signup` is on, and the guest home when it is off. `npm run dev` + the `roomsville-saas` launch entry (port 5174) previews SaaS mode.
  Free trial (18.10): a new organization is `trial` for `app_config.trial_days` (7) from sign-up; existing and default ones are `active`.
  Locked = trial ended (from the clock, `app.org_locked`/`app.hotel_locked`): `app.user_hotel_role` gives its staff nothing, it leaves the catalogue,
  `site_status.locked` pauses its site, and bookings and new properties are refused (`RVO10`). Only the super admin changes a subscription
  (`admin_set_subscription`: activate with a plan, or extend 1–90 days; trigger-protected). `sweep_trials` (service role, run with the queue)
  emails owners (`trial_*` kinds in `email_outbox`, `organization_id` instead of a booking) and `trial_grace_days` (7) after the end deletes
  properties with no bookings or money records, then the empty organization and its owners' accounts (Edge Function); a property with any
  booking or payment is kept and the super admin told (`trial_removal_held`). Plans and prices by country live in `lib/plans.ts`.
  Demo calls (18.11): owners ask from `/dashboard/demo` (`request_demo`; the email comes from their account, one open request per organization `RVD01`);
  the super admin is notified (`demo_requested`) and schedules them in Platform (`admin_set_demo_request`: confirm a future time with an optional https
  link, mark done, cancel; `RVD02` for a move that isn't allowed). Confirming or cancelling emails the person who asked (`demo_*` kinds in `email_outbox`).
  Sample data (18.12): a new pending property in a hotel organization gets sample room types, rooms (101–103, 201–202), extras (breakfast, airport
  pickup, priced by `app.sample_prices(currency)`) and a cancellation policy, from the `seed_sample_property` trigger. Rows carry `is_sample` (the policy:
  `hotel_setup.sample_policy`); only that trigger may set it (`app.seeding_samples`), and any real edit clears it (`guard_sample_flag`). `app.setup_problems`
  lists unchecked samples, so a property can't be submitted with them; `resolve_sample_data` (`POST /admin/hotels/:id/samples`) keeps or removes the rest
  (never a sample room with bookings, `RVO11`). Demo mode mirrors it in `content-api.ts` (its rooms are room types, so there is no separate rooms check).
  Booking widget (18.13): hotels paste `<div data-roomsville-booking></div><script src="{property site}/widget.js" async>` (`public/widget.js`;
  `data-hotel` on a single site, `data-theme`, `data-open="same"`). It frames `/widget` (`routes/widget.tsx`, outside the public layout and `SiteGate`):
  dates, guests, free room types from the public hotel read; Book opens `/rooms/{id}?stay` on the property site (new tab by default). The widget never
  holds rooms or takes payment, and sends only its height (`roomsville:resize`, checked by origin and frame id). Every other path refuses foreign frames
  (`vercel.json`: `frame-ancestors 'self'`); keep `/widget` and `/widget.js` out of that rule. The dashboard's `WidgetCard` gives the code and a preview.
  Scheduled jobs (18.14): `app.configure_jobs(url)` (SQL editor, once per project; null = off) makes pg_cron + pg_net call `POST /jobs/run` every
  10 minutes with a one-time token (`job_runs` keeps only its hash; `start_job_run` / `finish_job_run`, service role). No shared secret, and no
  migration ever schedules anything. New time-based work is a step in `runScheduledJobs`, safe to run twice. `/health` reports `jobs`: off | ok | late.
  `sweep_trials` removes nothing until two days after its warning was queued (`removal_warned_at`) and takes the longest-unchecked first.
  Billing: owners pay on `/dashboard/billing` (Starter or Group, 1/3/6/12 months, Paystack). Prices are `plan_prices` (monthly, per
  currency; naira only for now, other currencies get `RVG02` "talk to us"; keep `lib/plans.ts` in step); the client never sends an amount.
  `start_subscription_payment` (owners by membership, so a locked owner can pay) → Paystack (`RVS-` reference, metadata `kind: subscription`)
  → `confirm_subscription_payment` (service role, from verify or `charge.success`), which moves `organizations.paid_until` on, keeping unused
  trial or paid time (a plan switch converts it at the two prices). `paid_until` null = no end date. Locked = `app.subscription_locked`:
  an ended trial, or `paid_until` + `billing_grace_days` (7) passed; a paid organization is never removed. Plan limits (`app.plan_property_limit`:
  Starter 1, Group 5) refuse extra properties and too-small plans (`RVG01`). `sweep_subscriptions` (scheduled jobs) sends the reminders.
  Calendar sync (iCal): per physical room, on its dashboard page. In: `calendar_feeds` (max 5, `RVI01`; the URL is a key to the other
  site, so it has no select grant) are read by the scheduled jobs (`claim_calendar_feeds` → `readCalendar` → `apply_calendar_import`), which
  swaps that feed's `calendar_events`; `app.room_is_free` checks them. Never put imported dates in `room_blocks` (it refuses overlaps, and a
  double booking must be recorded and told: `calendar_clash`), and a failed read never frees a date (`calendar_failed` after 3 hours).
  Out: `GET /calendar/<token>.ics` (`room_calendar_links`, `room_calendar_export`): dates only, stays and blocks made here, never imported
  dates (two sites echoing each other would keep a cancelled stay blocked) nor unpaid holds. Our own stays come back as "closed", which is
  an echo unless they go past ours (`app.calendar_clashes`). Store no names from other calendars, and fetch only through `calendarUrl`
  (public https names) with redirects checked one by one. Demo mode adds sample dates (`lib/calendar-sync-api.ts`).
  Hotel previews: private pages for hotels that haven't signed up (Platform → Hotel previews, super admin only), at `{root}/preview#<code>`
  (`hotel_previews`: name, area, suggested address; 30 days; `create_hotel_preview`, `hotel_preview` → 404 removed, 410 expired `RVT01`). A preview is
  never a property: it creates no hotel, account or trial and takes no booking. The page must always say Roomsville made it, that it isn't the
  hotel's website and that rooms, prices and photos are examples; never use a hotel's own photos or logo there, and keep it noindex.
  Register a hotel: the super admin sets up a hotel's REAL property before its owner has an account (Platform → Register a hotel, `register_hotel`): an
  organization with `awaiting_owner` (no owner, `trial_ends_at` null: the trial hasn't started, sweeps skip it) and its pending property with samples. The
  private link `{slug}.<root>/#view=<code>` (`hotel_registrations`, 30 days, `renew_private_link`) opens the real site while it is pending:
  `lib/private-view.ts` takes the code out of the address (this tab only); the hotel's plain address opens it for anyone too (owner's decision, 2026-12-29; `{ slug }`
  instead of `{ code }`, same 30 days, noindex; self-signed-up pending hotels stay "coming soon"). `publicApi` reads through `POST /private-site/open` (service role after
  `private_hotel(code)`), `SiteGate` lets it past "coming soon", `PrivateNotice` says in the footer who made it and that its content is an example, and the booking page shows both payment choices switched off (`privateHold` in `lib/hold.ts`: this tab only, nothing reaches the server): keep both
  on any new hotel page. `hand_over_hotel` (`POST /admin/registrations/:id/owner`, invites a new email) makes the owner; the `start_with_owner` trigger on
  memberships starts the trial. Without an owner a hotel never goes live or gets a subscription (`RVO12`); `remove_registered_hotel` only then (`RVO13`).
  The Hotel previews card shows only while previews are left.
  Property types and shortlets: `hotels.property_type` (hotel | shortlet | guest_house | hostel; `RVO14` once live, super admin aside) decides the
  words (`wordsFor` in `lib/property-types.ts`: a shortlet has units and hosts) and the plans. On screen say "property", never "hotel", unless it is one.
  Hotels, guest houses and hostels take Starter/Group; an organization with only shortlets takes Basic, Business or Scale (`RVG05` otherwise), which
  also limit units (switched-on rooms) and team members (`RVG01`; `app.plan_*_limit`, mirrored by `PLAN_LIMITS`). What a plan includes is
  `app.hotel_has(hotel, feature)` (website, calendar_sync, analytics, custom_domain), mirrored by `planHas` / `can.has(feature, hotel)`; show an
  `UpgradeCard` where a feature is missing. A trial has everything but an own domain. Basic has no website: `site_status.website` is false and
  `SiteGate` forwards `{slug}.` to the marketplace, keeping the path and #code so emailed links work.
  Marketplace: the root domain serves `/hotels` (paths keep the old word), compare, wishlist, property and room pages with every live property whose
  `on_marketplace` is on (super admin's switch; the default organization is off it), filtered by type.
  Own domains: the owner asks (`request_custom_domain`), Roomsville adds it in Vercel and Supabase Auth by hand (`docs/DEPLOYMENT.md`), then connects it in
  Platform. `lib/tenant.ts` looks an unknown host up with `GET /site-by-domain/:domain`.
  Shortlet dashboard: the Overview is built around the unit calendar (`UnitBoard`, `admin_unit_board`: bookings, blocks and synced dates per unit);
  `admin_unit_performance` gives occupancy and average night (owners and managers, plans with analytics). In demo mode "Continue as a demo shortlet host".
- Hardening (Stage 17): the desk's lists are searched, counted and paged in Postgres (`admin_bookings_page`, `admin_guests_page`,
  `admin_desk_overview`); never load a whole list to count or filter it in the page (PostgREST stops at 1000 rows). `app.desk_bookings` and
  `app.desk_guests` are SECURITY DEFINER for speed and scope themselves once per hotel with `app.manages_hotel`; `db:test` proves they match RLS,
  so change them together with the policies. Searches and lookups that carry an email are POSTs (`readOnly: true` in `fetchAPI`), never query strings.
  `fetchAPI` always has a time limit (20 s reads, 30 s changes, 2 min uploads). `cn()` merges Tailwind classes, the last one wins: new theme
  shadow names must be added to it in `lib/utils.ts`. Manage tokens are redacted in logs (`redactManageToken`).
- RLS helpers live in the `app` schema (not exposed by PostgREST): `app.is_admin()`,
  `app.is_main_admin()`, `app.manages_hotel(id)`, `app.hotel_is_public(id)`. Use them
  in new policies instead of re-deriving staff scope.
- Room photos: `room_type_images` rows + the public `room-images` bucket, path
  `hotel_id/room_type_id/<uuid>.<ext>` (policies use `app.hotel_from_path(name)`). Upload as the
  caller, never with the service role. `room_types.images` no longer exists.
- Inactive hotels can't be booked (trigger, SQLSTATE `RVH01`); only the main admin changes
  `is_active` / `is_featured` (trigger). Reference data goes in `lookup_lists` / `lookup_items`.
- Run `npm run db:test` after any migration change, add checks for new policies, and
  regenerate `supabase/POLICIES.md` with `npm run db:test -- --policies`.
- `supabase/seed.sql` is pure SQL and must be a no-op when data already exists.
  Default auth users (admin, guest) are created by the `/seed` Edge Function endpoint
  through the Auth Admin API, idempotently.

### Naming
- DB is `snake_case`; API and frontend are `camelCase`. Convert in exactly one place
  (`keysToCamel` / `keysToSnake` in the API layer). No ad-hoc renames elsewhere.

### Styling
- Use theme tokens only (defined in `src/styles/theme.css`; Tailwind's default palette
  is disabled, so palette classes like `slate-500` don't exist):
  - brand inputs, four per mode: `primary`, `bg`, `surface`, `text`
  - derived: `strong`, `muted`, `subtle`, `surface-2`, `surface-3`, `hover`, `border`,
    `border-strong`, `primary-hover`, `primary-soft`, `primary-tint`, `focus`
  - fixed: `success`, `warning`, `danger`, `accent` (+ `-soft`), `highlight`, `chart-1..5`
  Never hard-code hex/rgb colours in components. Light and dark mode must both work;
  check contrast in both. Brand colours can be overridden at runtime (`lib/theme-tokens.ts`).
- Photo banners may use black/white overlays (`black/…`, `white/…`) for legibility.
- Shared UI lives in `src/components/shared/` (LoadingSpinner, ToneBadge, StarRating,
  Breadcrumb, ListPagination, ImageSlider, RichTextEditor). Toasts go through
  `lib/toast.ts`, never `sonner` directly. Rich text is sanitised with `lib/sanitize.ts`
  on save and on render. `/dashboard/design` shows all tokens and components.

### Secrets and environments
- Credentials live in `.env.local` (gitignored). `.env.example` holds placeholders only.
- Only `VITE_`-prefixed values reach the browser. Anything without the prefix
  (`PAYSTACK_SECRET_KEY`, `RESEND_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) is server-only
  and is set with `supabase secrets set`. Never import a service-role key in `src/`.
- Production takes real payments with a Paystack **live** key (owner approved, 2026-12-19; a Starter Business, so money lands
  in the owner's account and hotels are paid by hand). Local and test projects use **test** keys only. `PAYSTACK_ALLOW_UNVERIFIED_DEV` defaults to false.
- Experiments run against a separate test Supabase project. Never push migrations,
  functions or secrets to production without the owner's explicit approval.

### Environments (Stage 16)
- Three environments: local, a disposable test project, production (`docs/DEPLOYMENT.md`). One gitignored file each:
  `.env.local`, `.env.test.local`, `.env.production.local`. Releases follow `docs/RELEASE_CHECKLIST.md`.
- `GET /server/health` reports the function `VERSION` and the newest applied migration (`deployment_info`, service
  role only). Bump `VERSION` with every function change; `npm run env:check` compares both with the checkout.

### Edge Function (`supabase/functions/server/index.ts`)
- One Hono app under `/server`. Add endpoints there; reuse `verifyUserToken`,
  `getUserRole`, `requireUser`, the param validators and `must()`/`fromDb()`.
- Query with `clientFor(token)` so RLS applies. Use the service-role `admin` client only
  when the caller genuinely can't act as themselves, and say why in a comment.
- Every endpoint validates its input and returns camelCase via `keysToCamel`.
- After changes: `npm run functions:check`, `npm run functions:test`, and with the local
  stack running `npm run api:test`. Add checks for new endpoints to both test files.

### Auth
- Guests and staff have separate sessions: `customerAuth` / `useAuth()` (`/login`, `/account`) and
  `staffAuth` / `useStaffAuth()` (`/admin/login`, `/dashboard`), each with its own storage key.
  Dashboard code uses the staff session only. Roles come from `GET /me`, never from the client.
- The client calls the Edge Function through `fetchAPI` (`lib/http.ts`); dashboard calls pass the
  staff token so RLS scopes them. Guest profiles are created by the `on_auth_user_created` trigger.

### Errors
- Error messages name the real cause (room taken, hotel inactive, session expired,
  duplicate attempt, network). Never collapse every failure into one generic message.
- Edge Function errors use one JSON shape: `{ "error": "message" }` with a correct
  HTTP status.

## Git workflow

- One build stage per branch. Branch name: `type/author/rv-<n>-short-description`
  (e.g. `feat/claude/rv-1-theme-tokens`). Types: feat, fix, docs, chore, refactor.
- Commit message: `[RV-<n>] Summary` (RV = Roomsville, n = stage or ticket number).
- Each stage must run in the browser before the next one starts. After each stage,
  report what was verified and list anything that was not.
- PRs use `.github/pull_request_template.md` (Story / What changed / Why / How to test).

## Build plan

Stages, in order (one per branch):

0. Project rules (this file)
1. Theme tokens, dark mode, toasts, shared UI components
2. Core database: multi-hotel schema, RLS, grants, seed
3. Edge Function skeleton (Hono): case conversion, auth helpers, `/seed`, read endpoints
4. API layer and auth: customer vs admin sessions on separate storage keys, register/forgot password
5. Hotel content model: room images, room units, reopen dates, featured/active hotels, hotel config, lookup lists
6. Public browsing: search, hotels list, hotel detail, room detail, compare, wishlist
7. Pricing: one shared function (nights × rooms, child fees, services, taxes) with server recompute
8. Availability and time-limited holds (Postgres RPCs)
9. Booking flow and guest checkout
10. Payments (Paystack), ledger, refunds, confirmation emails (Resend)
11. User area: profile, my bookings, transactions, wishlist, payment methods, settings
12. Reviews and moderation
13. Notifications (Realtime)
14. Admin panel: KPIs, bookings, guests, hotels, rooms, staff roles, earnings, settings
15. Brand and content CMS
16. Environments and deployment: `docs/DEPLOYMENT.md`, `docs/RELEASE_CHECKLIST.md`, `npm run env:check`
17. Hardening review
18. Multi-tenant SaaS, one branch per step: 18.1 tenancy schema · 18.2 tenant isolation · 18.3 roles ·
    18.4 owner self-signup · 18.5 setup wizard · 18.6 subdomain routing (plus single-tenant mode) ·
    18.7 guest manage-booking link · 18.8 super-admin panel · 18.9 branches and marketing home · 18.10 free trial · 18.11 demo calls · 18.12 sample data · 18.13 booking widget · 18.14 scheduled jobs · calendar sync (iCal). The pre-SaaS product is frozen as tag
    `v1.0-standalone` / branch `standalone` for hotels hosted on their own.
