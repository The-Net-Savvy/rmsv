# Roomsville — hotel management

A hotel management app built from the "beautiful place" travel concept: landing page, demo auth, and a staff dashboard for rooms, availability, bookings and guests.

**Stack:** React 19 · Vite · TanStack Router (code-based routes with auth guards) · TanStack Query · Supabase (Auth + Postgres) · Tailwind CSS v4 · lucide icons

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

With no `.env.local`, the app runs in **demo mode**: accounts, sessions and data (seeded rooms, guests, bookings) are kept in `localStorage`, and emails are written to the browser console instead of being sent. Use "Reset demo data" in the sidebar to start over.

### Two kinds of account

| Who | Sign in at | Lands on | Demo button |
| --- | --- | --- | --- |
| Guests (customers) | `/login`, `/register` | `/account` | "Continue as demo guest" |
| Hotel staff | `/admin/login` | `/dashboard` | "Continue as demo manager" |

The two sessions are stored under **separate keys** (`roomsville-auth-customer` and
`roomsville-auth-staff` with Supabase, `roomsville:session:customer` / `:staff` in demo mode), so
a guest and a staff member can be signed in side by side and signing out of one leaves the other.
A staff account is refused on the guest login and vice versa. In demo mode any new email signs
in; a registered demo account checks its password.

To run against the local Supabase stack, put the local URL and anon key in `.env.local`
(`supabase status -o env` prints `API_URL` and `ANON_KEY`), keep `supabase functions serve`
running, and restart `npm run dev`.

## Environments and releases

Local, a disposable test project and production: environment files, linking, pushing migrations, deploying the
function, secrets, Vercel and preview branches are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md); every release
follows [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md). `npm run env:check` compares each project's
function version and newest migration (from `/health`) with your checkout and says which side is behind.

## Database (Supabase)

The schema lives in timestamped migrations under `supabase/migrations/`, with demo data in
`supabase/seed.sql` (9 hotels, room types, rooms, amenities, services and guest bookings;
skipped if hotels already exist). RLS policies and grants per table are listed in
[`supabase/POLICIES.md`](supabase/POLICIES.md).

```bash
npm run db:test                 # migrations + seed + RLS checks in in-memory Postgres (no Docker)
npm run db:test -- --policies   # same, and regenerate supabase/POLICIES.md

# Full local Supabase (Docker Desktop must be running; first start downloads the images)
supabase start
supabase db reset               # recreate the DB, apply migrations, load seed.sql
npm run db:test -- --url postgresql://postgres:postgres@127.0.0.1:54322/postgres
supabase db lint --level warning
supabase stop
```

The RLS checks run inside a transaction that is rolled back, so they leave the database
unchanged. Analytics is disabled in `supabase/config.toml` because its log shipper needs
the Docker daemon exposed on TCP on Windows and otherwise breaks `start` / `db reset`.
The local stack binds to all interfaces, so Studio (port 54323) is reachable from your
network while it runs; stop it with `supabase stop` on untrusted networks.

Registration stores name, phone (at least 7 digits) and address in the auth user's metadata;
the `on_auth_user_created` trigger copies them into `public.users` in the same transaction.
Accounts created with `app_metadata.staff = true` (service role only) get no guest profile.

> **Dashboard with Supabase (since Stage 4):** the dashboard reads rooms, bookings and guests from
> the multi-hotel schema through the staff endpoints below, and can check guests in and out, change
> booking status and toggle maintenance. Adding or editing rooms, adding guests and front-desk
> bookings are demo-mode only until the admin panel (Stage 14). The old single-property schema is
> kept for reference in `supabase/legacy/`.

> **Hotel content (since Stage 5):** hotels carry `is_featured`, map coordinates and Google Places
> data (`place_id`, `formatted_address`); inactive hotels are hidden from guests and a trigger refuses
> bookings for them (`RVH01` → 409). Each hotel has a `hotel_settings` row (check-in/out times,
> child age rules, policies) created by a trigger. Room photos live in `room_type_images` and the
> public Storage bucket `room-images` (path `hotel_id/room_type_id/file`; only staff of that hotel
> may write there). Rooms can be under maintenance until `reopens_on`. Reference data lives in
> `lookup_lists` / `lookup_items` (bed types, views, cancellation policies, service categories)
> and `amenities`; only the main admin edits them.

> **Public browsing (since Stage 6):** "N available for your stay" comes from Postgres, never from a
> stored counter. `room_type_availability(check_in, check_out, hotel?)` and
> `room_type_calendar(room_type, from, to)` count active rooms that have no blocking booking
> (`reservation_statuses.blocks_inventory`: pending holds, confirmed, completed) and no `room_blocks`
> row overlapping the stay (half-open ranges), and that are not under maintenance past check-in.
> Stays are 1–30 nights and can't start in the past. A party fits a room type when the per-room share
> (adults and children divided by rooms, rounded up) fits `max_adults` / `max_children`. Visitors keep
> a wishlist in localStorage; signing in merges it into the account (`POST /me/wishlist/merge`).

> **Pricing (since Stage 7):** one set of rules, computed in Postgres and mirrored to the cent by
> `src/lib/pricing.ts`: nightly rate × nights × rooms, plus a fee per child per night by age band
> (infant ≤ `infant_max_age`, child ≤ `child_max_age`, teen up to 17; set per hotel), plus extras
> (`per_booking`, `per_night`, `per_guest`, `per_guest_night` × quantity), plus tax (`tax_rate` %, named
> by `tax_label`) on the lot. Lines round to cents; tax rounds half up. Bookings store the guest ages
> (`child_ages`) and the breakdown (`nightly_rate`, `room_total`, `child_fees`, `services_total`,
> `tax_rate`, `tax_total`, `total`). Triggers price every booking on insert, re-total it when an
> extra is added, changed or removed, and re-price it when the room, dates or party change; a total
> sent by a client is always overwritten. The three worked examples in
> `supabase/tests/pricing-examples.json` are checked against both Postgres and the TypeScript copy.

> **Holds (since Stage 8):** Reserve calls `create_hold`, which puts a status-1 booking on each
> requested room with `hold_expires_at` = now + `app_config.hold_minutes` (default 15, 1–60, main
> admin only). All rooms are taken in one transaction: if fewer are free the call fails with
> `RVH02` ("Only N … left … nothing was held", HTTP 409) and holds nothing. One hold per browser:
> holds carry the browser's `client_id` (and the guest's `user_id` when signed in), and a new hold
> releases the old one (status 4), listing it in `released`. Expired holds stop blocking at once
> (`app.room_is_free` ignores them; `app.expire_holds()` marks them status 7). `get_payment_hold`
> returns live holds only (`RVH03` expired / `RVH04` released → 410); `release_hold` is safe to
> repeat. The calendar reports `heldRooms` per night. Demo mode keeps holds in localStorage with
> the same rules.

> **Checkout (since Stage 9):** `complete_checkout` turns the caller's live hold into confirmed
> bookings (status 2): guest name, email and phone (a signed-in guest's profile fills blanks; no
> address needed), extras (`booking_services`, priced by the triggers: per-stay and per-night extras
> on the first room, per-guest ones on every room, so the total matches the quote) and special
> requests. Checkout is the pay-at-hotel path (`payment_method = pay_at_hotel`, `payment_status =
> unpaid`); it is refused (`RVP01`, 409) when the hotel only takes online payment. The group is locked while it runs, so a repeated submit returns the
> same booking with `already_confirmed`. Errors name the cause: hold expired (RVH03) or released
> (RVH04) → 410, hotel inactive (RVH01) → 409, bad guest details → 400. `find_booking` reopens a
> confirmation by reference + email, or for the signed-in guest who made it. The checkout form is
> kept in sessionStorage per hold.

> **Currency and payments (since Stage 10a):** every hotel has one `currency` (ISO code, default
> USD); its rates, fees, extras, quotes and bookings are in it (a trigger copies it onto bookings).
> Only the main admin changes it, and not while confirmed bookings or live holds exist (`RVC01`,
> 409); amounts are not converted. `hotel_settings.accept_pay_at_hotel` / `accept_online_payment`
> choose how guests pay (at least one; online needs a currency Paystack charges: NGN, GHS, ZAR, KES,
> USD). Pay now: `start_payment` checks the hold like checkout, saves the guest details and opens
> one `payment_attempts` row (`RVP-…` reference, amount from the server's own total; an open
> attempt with the same amount is reused). The Edge Function initialises it with Paystack and the
> browser opens Paystack's popup; `/payments/:ref/verify` and the `charge.success` webhook both
> call `confirm_paid_hold` (service role only), which checks amount and currency, confirms the hold
> (`payment_status = paid`), and if the rooms were lost in the meantime marks `needs_refund`
> instead of booking. Every success writes one row to `payment_transactions`, an append-only
> ledger (updates and deletes raise 42501). Without `PAYSTACK_SECRET_KEY` online payment is
> refused (503) unless `PAYSTACK_ALLOW_UNVERIFIED_DEV=true` on a local stack, which shows a
> simulated popup (pay / decline / close); demo mode always simulates it.

> **Cancellations, refunds and emails (since Stage 10b):** each hotel sets
> `free_cancellation_hours` (full refund until that long before check-in; default 24) and
> `late_cancellation_refund_percent` (refund after that, until check-in; default 0). Times are the
> check-in date plus the hotel's check-in time **in UTC** (hotels have no time zone yet). Guests
> cancel from the confirmation (`cancel_booking`: reference + email, or their own account; every
> room booked together; repeat-safe). Checked in → `RVB01`, past check-in time → `RVB02` (409,
> "contact the hotel"). The desk cancels through the status change and always refunds in full. One
> bookings trigger handles both: it stamps `cancelled_at` / `cancelled_by` / `refund_percent` and,
> for a booking paid online, queues a row in `refunds` (one per room, never more than was paid).
> A payment whose rooms were lost (`needs_refund`) gets a full refund automatically. Only the Edge
> Function moves refunds on (`claim_refunds` / `update_refund`, service role): Paystack's Refund API
> (simulated payments get simulated refunds; without `PAYSTACK_SECRET_KEY` a Paystack refund is
> marked failed for staff to retry), then `refund.processed` / `refund.failed` webhooks. A processed
> refund writes a negative ledger row and sets `payment_status` to `refunded` / `partially_refunded`;
> a refunded booking can't be reopened (`RVB03`). Triggers queue emails in `email_outbox` (booking
> confirmed, booking cancelled, refund processed; one per event); the Edge Function sends them with
> Resend when `RESEND_API_KEY` is set, otherwise logs them (`[email:logged]` in the function log).
> Links in emails never carry the guest's email. Demo mode simulates all of it and keeps logged
> emails in localStorage (`roomsville:demo-emails`).

> **The guest's own area (since Stage 11):** `/account` has Profile, My bookings, Transactions,
> Wishlist, Payment methods, Notifications, Settings and Delete profile. Only bookings made while
> signed in belong to the account (`my_bookings`, `my_transactions`, `my_emails`); nothing is matched
> by email. A card is saved in `payment_methods` when a signed-in guest pays online with a reusable
> card (`save_payment_method`, service role, called after the payment is verified; simulated payments
> save a test Visa •••• 4081). Guests see brand, last 4, expiry and bank only: Paystack's
> authorization code and signature are not granted to `authenticated`. The default card is
> `users.default_payment_method_id` (a trigger refuses someone else's card; removing the default
> promotes the most recently used remaining card). Settings live in `users.settings` (`theme`,
> `marketing_emails`, `trip_reminders`; anything else is refused) and the theme is applied at
> sign-in. Deleting the account (`DELETE /me`, the guest types their email) removes the login,
> profile, wishlist and cards; bookings stay with the hotels, unlinked. It is refused while a stay
> is upcoming or under way (`RVU01`, also enforced by a trigger). Demo mode keeps cards per account
> in localStorage (`roomsville:demo-cards:<user>`).

> **Reviews and moderation (since Stage 12):** a guest reviews a stay from My bookings once they have
> checked out (booking status 3), signed in, once per stay (rooms booked together share one review).
> New reviews and any edit to the rating or words start as `pending`; staff who manage the hotel (the
> main admin, or a hotel admin for their hotels) publish (`approved`) or hide them at
> `/dashboard/reviews`, with an optional note the guest sees. Staff never change the words and guests
> never change a status (the `guard_review_update` trigger, 42501). The public sees approved reviews
> only (RLS); a guest also sees their own; `hotels_full` averages approved reviews and adds
> `rating_counts` (`{"1".."5"}`), shown as the rating summary on the hotel page. Demo mode keeps
> reviews in localStorage (`roomsville:demo-reviews`, seeded with approved sample reviews).

> **Notifications (since Stage 13):** in-app notices live in `notifications` (one row per person:
> `recipient` guest or staff, `kind`, title, body, link, `source` such as `db:bookings.confirmed` or
> `job:holds.sweep` so every notice can be traced, `actor_id`, `metadata`). Triggers create them
> (`app.notify`, `app.notify_staff`): booking confirmed and cancelled, payment failed (not
> abandoned), refund sent or failed, review waiting (also after an edit) and review published or
> hidden (with staff's note). A hold that expires after the guest started paying is found by
> `sweep_expired_holds` (service role; the Edge Function runs it at most once a minute, from the
> email queue and from `GET /notifications`). Staff only hear about hotels they manage, and the main
> admin chooses which events reach whom in `staff_notification_settings` (no row = on). People read,
> mark read and clear only their own notices; they arrive live over Realtime and show a toast,
> unless `metadata.suppress_toast` says the page that caused them already said so (set when you are
> the actor). Demo mode keeps them in localStorage (`roomsville:demo-notifications`,
> `roomsville:demo-notify-settings`) and delivers them across tabs.

> **Desk operations (since Stage 14a):** staff book walk-ins and phone bookings at the desk
> (`admin_create_booking`): the room must be a unit of a hotel they manage, switched on, out of
> maintenance and free (no booking, live hold or block; same advisory lock as holds). The price comes
> from the same Postgres pricing as the public site; the booking is pay-at-hotel and fires the usual
> confirmation email and notifications. Money taken at the desk is recorded with `admin_record_payment`
> (cash, card at the desk or bank transfer; never more than is still owed) as a new
> `payment_transactions` row (`provider = 'desk'`, `method`, `recorded_by`); when nothing is left to
> collect the booking becomes `paid`. Refunds are still only queued for online payments: money taken
> at the desk on a cancelled booking is settled by hand. Every status change is written to
> `booking_status_logs` by a trigger (from → to, staff / guest / system, who), shown as History in the
> booking panel. Room blocks (`room_blocks`) take a unit out for some nights; a block over a live
> booking or hold is refused (`RVR02`). Staff edit room types and units (room number, floor, switched
> on/off) and registered guests' name, phone and address (`admin_update_guest`; a hotel admin only for
> guests who booked one of their hotels; the email is the guest's sign-in and stays theirs).
> `created_by` / `updated_by` are stamped by the `app.stamp_audit` trigger on hotels, settings, room
> types, units, services, amenities, lookup items, bookings, users, blocks and room photos. Demo mode
> keeps desk payments, the status log and blocks in localStorage (`roomsville:demo-desk-payments`,
> `roomsville:demo-status-log`, `roomsville:demo-room-blocks`; "Reset demo data" clears them) and a
> demo room is one room type with one unit.

> **Staff, earnings and settings (since Stage 14b):** the main admin runs the team on
> `/dashboard/team`. Adding someone by email goes through the Edge Function: an existing staff
> account or a guest account is a 409 (staff need their own work email); a new email gets a Supabase
> invite (`/admin/accept-invite`, where they choose a password) and is marked staff before
> `admin_set_staff` gives it a role and hotels (a hotel admin needs at least one). Nobody changes or
> removes their own role (`RVS02`), and the last main admin can't be removed or demoted (`RVS03`).
> Accounts marked staff never keep a guest profile (trigger on `auth.users`). `admin_staff_list` shows
> a hotel admin only themselves, the main admins and staff who share a hotel with them.
> Earnings come from `admin_earnings` (security invoker, so RLS scopes it): booked value counts each
> confirmed, checked-out or cancelled stay on the day it was confirmed (cancelled ones apart),
> collected is the money taken for those bookings, online or at the desk, minus refunds, and "to
> collect" is what is still owed; one row per currency, never added across currencies. The
> Transactions list reads the ledger (`payment_transactions`) with the same date and hotel filters.
> Platform settings live in `app_config`: hold minutes, `online_payments` (`on` / `off`; when off,
> `/config` offers no online payment and a new payment attempt is refused, `RVP04`) and the contact
> email, phone and address shown in the site footer. Demo mode keeps the team and settings in
> localStorage (`roomsville:demo-staff`, `roomsville:demo-settings`; "Reset demo data" clears them)
> and logs the invite email.

> **Brand and content (since Stage 15):** the main admin edits the public site on
> `/dashboard/brand-content` (`/admin/brand-content` redirects there): the four brand colours per mode
> (`site_settings.brand`, applied at runtime; Postgres refuses a set that fails the contrast rules,
> `RVW01`: text on background and on surface ≥ 4.5, white on primary and primary on surface ≥ 3),
> site name and tagline, a logo for light and dark mode (PNG, JPEG, WebP or AVIF ≤ 2 MB in the public
> `brand-assets` bucket; no SVG; the built-in mark is the fallback), the promo banner (its `version`
> goes up when the message or link changes or it is switched back on, so a dismissed banner shows
> again), footer columns and bottom bar (`RVW02` for unsafe links: internal `/paths`, https, mailto,
> tel), pages (`cms_pages`: About, Contact, Help, Privacy, Terms, the account and app page headings,
> and custom pages at `/p/<slug>`; a hero plus blocks: rich text, features, FAQ, call to action, image,
> contact form, `RVW03` when a block is malformed; built-in pages can't be deleted or re-slugged,
> `RVW04`) and the blog (`blog_posts`, `blog_categories`; a post with a future `published_at` stays
> hidden until then). Rich text is sanitised on save and on render. Contact messages go only through
> `submit_enquiry` (honeypot field `website`; at most 3 per email and 5 per browser an hour, `RVE01`)
> into `contact_enquiries`, and every staff member who can read it gets an `enquiry_received`
> notice (hotel admins only for their hotels' enquiries). Staff mark them read, replied or archived;
> who and when is stamped by a trigger. Public CMS reads are `Cache-Control: no-cache` and time out
> after 6 seconds in the browser; when they fail, the site falls back to the built-in defaults
> (`lib/site-defaults.ts`, generated from the seed) and says so on content pages. Demo mode keeps
> it all in localStorage (`roomsville:demo-cms`, `roomsville:demo-enquiries`; "Reset demo data"
> clears them) and keeps uploaded logos as data URLs.

> **Clock skew on Docker Desktop:** if the Docker VM's clock runs ahead of Windows, tokens look
> "issued in the future" (supabase-js warns in the console) and the API can answer 401 "session
> token was rejected". Restarting Docker Desktop (or `wsl --shutdown`) resyncs the clock.

## API (Edge Function `server`)

One Hono app on Deno, [`supabase/functions/server/index.ts`](supabase/functions/server/index.ts),
served at `/functions/v1/server`. Responses are camelCase; errors are always
`{ "error": "message" }` with a real HTTP status. Reads run with the caller's token, so
RLS decides what each caller sees.

| Method | Path | Auth | What |
| --- | --- | --- | --- |
| GET | `/health` | none | `{ status, version, database, migration, migrations, jobs }` (`jobs`: `off`, `ok` or `late`) |
| POST | `/jobs/run` | one-time token | `{ token }` from the database's timer (`app.configure_jobs`) → runs refunds, lapsed holds, trials and emails; counts only |
| GET | `/me` | user | Signed-in user, role (`main_admin` / `hotel_admin` / `user`), profile |
| PATCH | `/me` | guest | Update own profile: `fullName`, `phone` (≥ 7 digits), `addressLine`, `city`, `state`, `postalCode`, `country` |
| GET | `/admin/rooms`, `/admin/rooms/:id` | staff | Physical rooms with room type and hotel (RLS: a hotel admin sees only their hotels) |
| PATCH | `/admin/rooms/:id` | staff | `{ status, reopensOn? }` (a reopen date needs maintenance and must be after today; making a room available clears it), `roomNumber` (unique per hotel, 409), `floor`, `isActive`; other fields are a 400 |
| GET | `/admin/rooms/:id/calendar` | staff | `?from&to` (default today + 60 nights, at most a year) → `{ nights, blocks }`; each night is `free`, `booked`, `held`, `blocked`, `maintenance` or `off`, with the booking reference and guest or the block |
| POST | `/admin/rooms/:id/blocks` | staff | `{ startsOn, endsOn, reason? }` → 201; 409 (`RVR02`) when a booking or live hold is on those nights |
| DELETE | `/admin/room-blocks/:id` | staff | Remove a block |
| POST | `/admin/hotels/:id/room-types` | staff | `{ name, description, basePrice, maxAdults, maxChildren, beds, sizeSqm, isActive }` → 201 |
| PATCH | `/admin/room-types/:id` | staff | Any of the room type fields above |
| POST | `/admin/room-types/:id/rooms` | staff | `{ roomNumber, floor? }` → 201 (a new unit); a room number already in the hotel is a 409 |
| GET | `/admin/hotels`, `/admin/hotels/:id` | staff | Hotels the caller manages (main admin: all, inactive too) with settings and unit counts; detail adds room types with photos, services, amenities |
| PATCH | `/admin/hotels/:id` | staff | Details, address, `latitude`+`longitude`, `placeId`, `formattedAddress`; `isActive` / `isFeatured` / `currency` main admin only (deactivating also unfeatures; currency is locked while bookings or holds exist, 409) |
| PATCH | `/admin/hotels/:id/settings` | staff | `checkInTime`, `checkOutTime` (HH:MM), `infantMaxAge` < `childMaxAge`, `minCheckInAge`, `cancellationPolicy`, `houseRules`, `petsAllowed`, `smokingAllowed`, `acceptPayAtHotel`, `acceptOnlinePayment` (at least one; online needs a Paystack currency), `freeCancellationHours` (0–720), `lateCancellationRefundPercent` (0–100), `extra` |
| POST / PATCH / DELETE | `/admin/hotels/:id/services`, `/admin/services/:id` | staff | Services (extras) of a hotel; a service on bookings can't be deleted (409), switch it off |
| POST | `/admin/room-types/:id/images` | staff | Multipart `file` (+ `alt`): JPEG/PNG/WebP/AVIF ≤ 5 MB, stored in `room-images` with the caller's token |
| PATCH / DELETE | `/admin/room-images/:id` | staff | `{ sortOrder }` (0 = cover) or `{ alt }`; delete also removes the stored file |
| GET | `/lookups` | none | Lookup lists with items (`?list=code` for one); guests see active items only |
| POST / PATCH / DELETE | `/admin/lookups/:code/items`, `/admin/lookup-items/:id` | main admin | Lookup items; labels are unique per list, case-insensitive (409) |
| POST / PATCH / DELETE | `/admin/amenities`, `/admin/amenities/:id` | main admin | Amenities (code derived from the name) |
| POST | `/admin/bookings/search` | staff | `{ filter?, q?, hotelId?, roomId?, from?, to?, today?, page?, pageSize? }` (a POST so a searched email stays out of the URL) → one page of `items` with `total`, `counts` per tab, `booked` value per currency and `hotels`. Bookings (live online holds included, as "Online hold" when no details yet; released holds left out) with desk status (`pending`, `confirmed`, `checked_in`, `checked_out`, `cancelled`), room and guest |
| PATCH | `/admin/bookings/:id` | staff | `{ status }`; impossible moves (e.g. pending → checked out) are a 409 that says why |
| GET | `/admin/bookings/:id` | staff | One booking with price parts (nightly rate, room, child fees, extras, tax), extras, payments and refunds (with who recorded them), status history, `paid` and `owed` |
| POST | `/admin/bookings` | staff | Desk booking `{ roomId, checkIn, checkOut, adults, childAges, guestName, guestEmail, guestPhone?, userId?, specialRequests? }` → 201 booking detail; 409 when the room is taken, blocked, switched off or under maintenance |
| POST | `/admin/bookings/:id/payments` | staff | `{ amount, method: cash\|card\|transfer }` → booking detail; more than is owed is a 400, a cancelled or unconfirmed booking a 409 |
| GET | `/admin/overview` | staff | `?today=YYYY-MM-DD`: in house, arrivals and departures, the month's booked value, rooms taken on the next 14 nights, the 5 newest bookings |
| POST | `/admin/guests/search` | staff | `{ q?, page?, pageSize? }` → one page of registered guests plus contact details from bookings made without an account, each with `stays`, `lastStay` and `spent`, and a `summary` of the whole directory |
| PATCH | `/admin/guests/:id` | staff | `{ fullName, phone, addressLine, city, state, postalCode, country }` for a registered guest (main admin, or staff of a hotel the guest booked); `contact:` guests are a 400 |
| POST | `/seed` | none, but `SEED_ENABLED=true` required | Creates the default admin + guest accounts (idempotent) |
| GET | `/hotels` | optional | Active hotels. `q`, `city`, `country`, `minPrice`, `maxPrice` (in `currency`, default USD: a price filter only lists hotels in that currency), `minStars`, `minRating`, `amenities` (codes, all required), `featured` (`true`/`false`), `sort` (`name`, `price_asc`, `price_desc`, `rating`), `page`, `pageSize` (≤ 50). With a stay (below) only hotels with enough free rooms for the party, each with `availableRooms` |
| GET | `/hotels/:idOrSlug` | optional | Hotel + amenities + room types (room count, `images` and `photos`) + services + `settings` + `reviews`. With a stay, each room type has `availableRooms` and `fitsParty` |
| GET | `/hotels/:idOrSlug/room-types` | optional | Room types of a hotel |
| GET | `/room-types/:id` | optional | One room type with its hotel and hotel settings; with a stay, `availableRooms` and `fitsParty` |
| GET | `/room-types/:id/calendar` | optional | `from`, `to` (≤ 120 nights): free and held rooms per night |
| GET | `/quote` | optional | `roomTypeId`, a stay, `ages=4,9` (one per child), `services=<id>:<qty>,…` → full price breakdown from Postgres (`quote_stay`) |
| POST | `/holds` | optional | `{ roomTypeId, checkIn, checkOut, rooms, adults, childAges, clientId }` → 201 hold (references, expiry, `secondsLeft`, totals) + `released`; 409 when not enough rooms are free |
| GET | `/holds/:group` | optional | `?clientId=` (or a guest token): the caller's live hold; 404 if not theirs, 410 if expired or released |
| DELETE | `/holds/:group` | optional | `?clientId=` (or a guest token): release it → `{ released }` (repeat-safe) |
| POST | `/holds/:group/checkout` | optional | `{ clientId, guest: { fullName, email, phone }, services: [{ serviceId, quantity }], specialRequests }` → 201 confirmation (pay at the hotel); a repeat → 200 with `alreadyConfirmed`; 410 hold over, 409 hotel inactive, 400 names the bad field |
| POST | `/holds/:group/payments` | optional | Same body as checkout → 201 `{ reference, amount, currency, email, provider, accessCode, expiresAt }` (200 when an open attempt is reused, or `{ alreadyConfirmed, booking }`); 409 when the hotel doesn't take online payment; 503 when online payment isn't configured |
| POST | `/payments/:reference/verify` | optional | `{ clientId, outcome? }` (`outcome` only for simulated payments) → 200 `{ status: 'paid', booking }`; 202 still pending; 402 declined; 409 paid but the rooms were taken (refund due, names the reference) |
| POST | `/webhooks/paystack` | Paystack signature | `x-paystack-signature` = HMAC SHA512 of the raw body; `charge.success` confirms the hold like verify; `refund.processed` / `refund.failed` settle a refund; 401 on a bad signature |
| POST | `/bookings/:reference/cancel` | optional | `{ email }` (optional for the guest who booked) → 200 the confirmation, cancelled, with `refunds`; a repeat → `alreadyCancelled`; 404 wrong email; 409 checked in or past check-in time |
| POST | `/admin/refunds/:reference/retry` | staff | Put a failed or stuck refund back in the queue and send it now; 409 if already processed |
| POST | `/admin/outbox/run` | main admin | Send queued refunds and emails now → counts and `emailMode` |
| POST | `/bookings/lookup` | optional | `{ reference, email? }` (email optional for the guest who booked) → the confirmation; 404 "No booking matches that reference and email" |
| GET | `/config` | none | `{ holdMinutes, onlinePayment, email, contact }` (`onlinePayment`: `paystack`, `simulated` or `null`, also `null` when the main admin switched it off; `email`: `resend` or `log`; `contact`: `{ email, phone, address }`) |
| GET | `/admin/settings` | staff | `{ holdMinutes, onlinePayments, contact, paymentProvider, emailMode, canEdit }` |
| PATCH | `/admin/config` | main admin | Any of `holdMinutes` (1–60), `onlinePayments` (`on`/`off`), `contactEmail`, `contactPhone`, `contactAddress` → the settings |
| GET | `/admin/staff` | staff | `{ items, canEdit }`: staff with role, hotels, last sign-in and `invitePending` (a hotel admin sees themselves, the main admins and staff of their hotels) |
| POST | `/admin/staff` | main admin | `{ email, fullName?, role, hotelIds }` → 201 with `invited` (a new email gets an invite); 409 already staff or a guest account; 400 a hotel admin without hotels |
| PATCH / DELETE | `/admin/staff/:id` | main admin | `{ role?, hotelIds?, fullName? }` / remove (204); 409 for your own role or the last main admin |
| POST | `/admin/staff/:id/invite` | main admin | Send the invite again while it is pending; 409 once they signed in |
| GET | `/admin/earnings` | staff | `?from&to&hotelId` (default the last 30 days, at most a year) → `{ totals, byHotel, daily }` per currency |
| GET | `/admin/transactions` | staff | `?from&to&hotelId&kind=payment\|refund&provider=paystack\|simulated\|desk&page&pageSize` → `{ items, total, totals }` |
| GET | `/locations` | none | `q`: cities and countries with hotel counts (search suggestions) |
| GET | `/me/wishlist` | guest | Saved hotels with details (staff get a 403) |
| PUT / DELETE | `/me/wishlist/:hotelId` | guest | Save or remove a hotel (inactive hotels are a 404) |
| POST | `/me/wishlist/merge` | guest | `{ hotelIds }` from the visitor's browser list → `{ merged, skipped, items }` |
| GET | `/me/bookings` | guest | The account's bookings (one entry per group of rooms, with cancellation terms and refunds) |
| GET | `/me/transactions` | guest | Payments and refunds for those bookings, newest first |
| GET | `/me/notifications` | guest | `{ emails, emailMode }`: emails sent or queued about those bookings |
| GET | `/me/payment-methods` | guest | `{ items, defaultId }`: saved cards (no authorization codes) |
| DELETE | `/me/payment-methods/:id` | guest | Remove a card → `{ removed, defaultId }` |
| PATCH | `/me` | guest | Profile fields, `settings: { theme, marketingEmails, tripReminders }` (merged) and `defaultPaymentMethodId` (404 if not your card) |
| GET | `/me/deletion` | guest | `{ blockers }`: upcoming or current stays that stop the account being deleted |
| DELETE | `/me` | guest | `{ confirmEmail }` → `{ deleted: true }`; 400 wrong email, 409 upcoming stay |
| GET | `/me/reviews` | guest | The account's reviews, any status, with `stayReference` (the My bookings reference), staff's note |
| POST | `/me/reviews` | guest | `{ bookingReference, rating, title?, body? }` → 201 pending review; 404 not your booking, 409 not checked out yet or already reviewed |
| PATCH / DELETE | `/me/reviews/:id` | guest | Change `rating`, `title`, `body` (back to pending) or delete it |
| GET | `/admin/reviews` | staff | `?status=pending\|approved\|hidden\|all&hotelId=` → `{ items, counts }` for the hotels they manage |
| PATCH | `/admin/reviews/:id` | staff | `{ status, note? }`: publish, hide or move back to waiting; 404 for another hotel's review |
| GET | `/notifications` | guest or staff | `?limit=&unread=true\|false` → `{ items, unreadCount }`: the caller's own notices |
| POST | `/notifications/read` | guest or staff | `{ ids? }` (none = all) → `{ updated, unreadCount }` |
| DELETE | `/notifications/:id` | guest or staff | Clear one notice → `{ removed, unreadCount }` |
| GET | `/admin/notification-settings` | staff | `{ kinds, canEdit, staff }`: each staff member's events (`events` keys are the event names); hotel admins see their own row |
| PUT | `/admin/notification-settings` | main admin | `{ adminId, kind, enabled }` → that staff member's row |
| GET | `/site` | none | Site name, tagline, brand, logos, promo, footer, contact, page titles (`no-cache`) |
| GET | `/pages/:slug` | none | A published page with hero and blocks; 404 when unknown or unpublished |
| GET | `/blog` | none | `?category&page&pageSize` (≤ 30) → published posts, categories, total |
| GET | `/blog/:slug` | none | A published post with `bodyHtml` and up to 3 more posts |
| POST | `/enquiries` | optional | `{ name, email, phone?, topic?, hotelId?, bookingReference?, message, clientId?, website }` → 201; 429 too many (`RVE01`); a filled `website` is accepted and dropped |
| GET / PATCH | `/admin/site` | staff / main admin | Site settings; PATCH any of `siteName`, `tagline`, `brand`, `promo`, `footer` (400 for unreadable colours or unsafe links) |
| POST / DELETE | `/admin/site/logos/:mode` | main admin | `light` or `dark`: multipart `file` (PNG, JPEG, WebP or AVIF ≤ 2 MB) replaces the logo; DELETE goes back to the built-in one |
| GET / POST / PATCH / DELETE | `/admin/pages`, `/admin/pages/:id` | main admin | Pages; a slug in use is a 409, built-in pages can't be deleted or re-slugged (409) |
| GET / POST / PATCH / DELETE | `/admin/blog`, `/admin/blog/posts/:id` | main admin | Posts (drafts and scheduled too) and categories |
| POST / PATCH / DELETE | `/admin/blog/categories`, `/admin/blog/categories/:id` | main admin | Categories; a name or slug in use is a 409 |
| GET | `/admin/enquiries` | staff | `?status=open\|new\|read\|replied\|archived\|all&page&pageSize` → `{ items, total, counts, scope }` (RLS: a hotel admin sees their hotels' enquiries) |
| PATCH | `/admin/enquiries/:id` | staff | `{ status }` |
| GET | `/amenities` | none | Amenity list, `scope` = `hotel`, `room` or `all` |

A **stay** is `checkIn` + `checkOut` (both or neither, `YYYY-MM-DD`) with optional `rooms` (1–9),
`adults` (default 2) and `children`. Invalid stays are a 400 that says what is wrong.

Send the anon key as `apikey`, and `Authorization: Bearer <user access token>` when signed in
(or the anon key when not). A present-but-expired token gets a 401, not a silent anonymous view.

### Run locally

```bash
cp supabase/functions/.env.example supabase/functions/.env   # once; enables /seed and sets PUBLIC_SUPABASE_URL
supabase start
supabase functions serve --env-file supabase/functions/.env  # hot reload; leave running
npm run api:test          # 262 end-to-end checks against the local stack
npm run pricing:test      # the client's pricing rules against the worked examples (no stack needed)
npm run functions:test    # unit tests (case conversion, CORS, error shape) — no stack needed
npm run functions:check   # deno check + lint
```

The frontend's `SeedLoader` calls `POST /seed` once per browser session when Supabase is
configured. Default local accounts: `admin@roomsville.test` / `roomsville-admin` (main admin)
and `guest@roomsville.test` / `roomsville-guest` (guest with a saved address).

Email links (confirmation, password reset) and OAuth return to `/auth/callback`;
`supabase/config.toml` allows `http://localhost:5173/**` for that. Reset emails land in the local
mail catcher at http://127.0.0.1:54324. Google sign-in needs the Google provider enabled in the
project; until then the button says so instead of redirecting.

> Locally, Supabase's gateway answers CORS preflights itself with `*`. On hosted projects the
> function's own allow-list (`ALLOWED_ORIGINS`) applies, which is why CORS is covered by the
> unit tests rather than `api:test`.

### Deploy (test project first — never production without approval)

```bash
supabase link --project-ref <test-project-ref>
supabase secrets set ALLOWED_ORIGINS=https://your-test-site.example
# Only on disposable test projects, and with your own passwords:
supabase secrets set SEED_ENABLED=true SEED_ADMIN_PASSWORD=... SEED_USER_PASSWORD=...
supabase functions deploy server            # builds with Docker
supabase functions deploy server --use-api  # no Docker on this machine: bundles server-side
```

`verify_jwt` is off for `server` in `supabase/config.toml` because anonymous visitors must be able
to browse; the function verifies user tokens itself (`verifyUserToken`). `SUPABASE_URL`,
`SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically.
Leave `SEED_ENABLED` unset in production: `/seed` then answers 403.

## Routes

| Path | What |
| --- | --- |
| `/` | Home: search (place suggestions, dates, rooms/adults/children with ages), featured hotels, destinations |
| `/hotels` | Search results: price, class and amenity filters, sort, pagination; with dates only hotels that have room for the party |
| `/hotels/$slug` | Hotel: gallery, rooms with "N available for your stay", quick look, amenities, rating summary (average, count, per star) and approved reviews, rules, extras, map |
| `/rooms/$roomTypeId` | Room: photos, details, date picker with sold-out nights greyed, guests with ages, extras, price breakdown (room, child fees by band, extras, tax) checked against the server, Reserve (holds the rooms) |
| `/book?hold=<id>` | Checkout for a hold: countdown, guest details (prefilled when signed in), extras, special requests, pay at the hotel, live price; "Choose other dates" releases it; when it expires, "Select Room & Dates Again" |
| `/booking/$reference` | Booking confirmation (opens straight after checkout or for the guest who booked; otherwise asks for the email) |
| `/booking` | Find a booking by reference + email |
| `/compare` | Up to 4 room types side by side (kept in this browser) |
| `/wishlist` | Saved hotels; visitors' list merges into the account on sign-in |
| `/login` | Guest sign-in (email, Google, demo guest) |
| `/register` | Guest registration: name, email, phone, password, address |
| `/forgot-password`, `/reset-password` | Request a reset link; choose a new password |
| `/auth/callback` | Finishes email-link and OAuth sign-ins, then goes to `next` or `/account` |
| `/account` | Guest profile: name, phone, address (Google Places fills city, state, postal code, country when a key is set) |
| `/account/bookings` | Upcoming and past stays, each with what cancelling now would refund, and Cancel; past stays: write, edit or delete a review (with its approval status) |
| `/account/transactions` | Online payments and refunds for the account's bookings |
| `/account/wishlist` | Saved hotels |
| `/account/payment-methods` | Saved cards: set default (kept on the account), remove |
| `/account/notifications` | Updates (live in-app notices: read, mark all read, clear) and Emails sent about the account's bookings |
| `/account/settings` | Theme, trip reminders, offers and news; change password |
| `/account/delete` | Delete the account (refused while a stay is upcoming) |
| `/admin/login` | Staff sign-in (demo manager) |
| `/admin/accept-invite` | An invited staff member chooses a password, then lands on the dashboard |
| `/dashboard` | Overview: occupancy, arrivals/departures with check-in/out, revenue for the last 30 days (booked, collected, to collect, chart), 14-day forecast, recent bookings |
| `/dashboard/earnings` | Earnings by confirmation date (7/30/90 days or any range, hotel filter, currency tabs): booked, collected, to collect, cancelled, per-day chart with a table view, by hotel; Transactions (payments and refunds, kind and provider filters) |
| `/dashboard/team` | Staff: add by email (invite), role and hotels, resend invite, remove (main admin; others read) |
| `/dashboard/settings` | Pay now on/off, payment and email mode of the server, hold minutes, contact details for the footer (main admin; others read) |
| `/dashboard/rooms` | Room inventory with category filters, search, add room |
| `/dashboard/rooms/$roomId` | Room details, gallery, facilities, unit (room number, floor, offered), desk booking with a calendar that greys booked, held, blocked and closed nights, blocked nights (add, remove), maintenance with an optional reopen date |
| `/dashboard/bookings` | All bookings by status with search, hotel and date filters, inline status changes; a row opens the booking panel (guest, stay, price, payments with "Record a payment", history); New booking books at the desk |
| `/dashboard/guests` | Guest directory with stays and lifetime spend, add guest, edit a registered guest's name, phone and address |
| `/dashboard/hotels` | Hotels with active / featured switches (main admin), rooms, check-in time, price from; booking hold minutes (main admin) |
| `/dashboard/hotels/$hotelId` | Hotel details and address (Google Places when `VITE_GOOGLE_PLACES_KEY` is set), check-in rules and policies, services, room types and units (add, edit, add unit), room photos (upload, reorder, cover, delete) |
| `/dashboard/reviews` | Review moderation: waiting / published / hidden tabs, hotel filter, publish or hide with a note to the guest |
| `/dashboard/notifications` | Staff inbox (unread filter, mark all read) and "Who gets what": the staff × event grid (main admin edits) |
| `/dashboard/reference` | Lookup lists and amenities (main admin edits; others read) |
| `/about`, `/contact`, `/help`, `/privacy`, `/terms` | CMS pages (hero + blocks); Contact has the enquiry form |
| `/p/$slug` | Custom CMS pages |
| `/blog`, `/blog/$slug` | Blog index (category filter, pages) and post |
| `/dashboard/brand-content` | Brand (colours with contrast checks and live preview, name, logos), Layout (promo, footer), Pages, Blog, Enquiries (hotel admins: Enquiries only) |
| `/dashboard/design` | Design system: theme tokens, brand colours with contrast (edited in Brand & content), toasts, shared components |

## Structure

```
src/
  router.tsx            route tree, guards, loaders (ensureQueryData)
  lib/api.ts            one Api interface, two backends: localStorage + Edge Function
  lib/auth.ts           guest + staff sessions (separate storage), useAuth / useStaffAuth
  lib/http.ts           fetchAPI + authHeaders for the Edge Function
  lib/case.ts           the client's only snake_case ⇄ camelCase converter
  lib/types.ts          shared interfaces (dashboard, accounts, API shapes)
  lib/queries.ts        TanStack Query options and mutations
  lib/content-api.ts    hotel content (hotels, settings, services, photos, lookups, amenities): demo + Edge Function
  lib/content-queries.ts  queries and mutations for the content model
  lib/public-api.ts     guest-facing reads (search, hotel, room, calendar, places): demo + Edge Function
  lib/public-queries.ts queries for the public site (keys start with 'public')
  lib/search.ts         URL search params ⇄ stay, shared validation messages
  lib/wishlist.ts       visitor + account wishlist with merge on sign-in
  lib/compare.ts        compare list (localStorage, max 4)
  lib/pricing.ts        pricing rules (client copy of the Postgres functions; no imports)
  lib/hold.ts           holds: browser id, create / get / release, release toasts (demo + Edge Function)
  lib/demo-holds.ts     demo-mode holds in localStorage (read by demo availability)
  lib/checkout.ts       checkout draft, booked holds and confirmation emails in sessionStorage
  lib/cms-api.ts        brand, pages, blog, enquiries: demo + Edge Function
  lib/site.tsx          BrandWebsiteProvider / useSite (falls back to lib/site-defaults.ts)
  components/admin/cms/ Brand & content tabs
  components/public/    PageBlocks, PageHero, ContactForm, SmartLink, PublicLayout, SearchBar, SearchFields, HotelCard, RoomType, MapLocation
  components/           UI kit, Calendar, room cards
  routes/               landing, public/*, auth/*, account/*, dashboard/*
supabase/migrations/    schema, RLS policies, grants (timestamped)
supabase/seed.sql       demo data (no-op when hotels exist)
supabase/tests/         db-test.mjs (migration + RLS), api-test.mjs (Edge Function end-to-end)
supabase/functions/server/  Hono API (index.ts) + unit tests (index.test.ts)
```
