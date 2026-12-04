# Roomsville — hotel management

A hotel management app built from the "beautiful place" travel concept: landing page, demo auth, and a staff dashboard for rooms, availability, bookings and guests.

**Stack:** React 19 · Vite · TanStack Router (code-based routes with auth guards) · TanStack Query · Supabase (Auth + Postgres) · Tailwind CSS v4 · lucide icons

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

With no `.env`, the app runs in **local demo mode**: any email/password signs in, and data (seeded rooms, guests, bookings) is kept in `localStorage`. Use "Reset demo data" in the sidebar to start over.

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

> **In transition (Stages 2–4):** the database now uses the multi-hotel model, but the
> dashboard's Supabase mode still talks to the old single-property tables. Until Stage 4
> rewires the API layer, run the app in **local demo mode** (no `.env`). The old schema is
> kept for reference in `supabase/legacy/`.

## API (Edge Function `server`)

One Hono app on Deno, [`supabase/functions/server/index.ts`](supabase/functions/server/index.ts),
served at `/functions/v1/server`. Responses are camelCase; errors are always
`{ "error": "message" }` with a real HTTP status. Reads run with the caller's token, so
RLS decides what each caller sees.

| Method | Path | Auth | What |
| --- | --- | --- | --- |
| GET | `/health` | none | `{ status, version, database }` |
| GET | `/me` | user | Signed-in user, role (`main_admin` / `hotel_admin` / `user`), profile |
| POST | `/seed` | none, but `SEED_ENABLED=true` required | Creates the default admin + guest accounts (idempotent) |
| GET | `/hotels` | optional | Active hotels. `q`, `city`, `country`, `minPrice`, `maxPrice`, `sort` (`name`, `price_asc`, `price_desc`, `rating`), `page`, `pageSize` (≤ 50) |
| GET | `/hotels/:idOrSlug` | optional | Hotel + amenities + room types (with room count) + services |
| GET | `/hotels/:idOrSlug/room-types` | optional | Room types of a hotel |
| GET | `/room-types/:id` | optional | One room type with its hotel |
| GET | `/amenities` | none | Amenity list, `scope` = `hotel`, `room` or `all` |

Send the anon key as `apikey`, and `Authorization: Bearer <user access token>` when signed in
(or the anon key when not). A present-but-expired token gets a 401, not a silent anonymous view.

### Run locally

```bash
cp supabase/functions/.env.example supabase/functions/.env   # once; enables /seed locally
supabase start
supabase functions serve --env-file supabase/functions/.env  # hot reload; leave running
npm run api:test          # 37 end-to-end checks against the local stack
npm run functions:test    # unit tests (case conversion, CORS, error shape) — no stack needed
npm run functions:check   # deno check + lint
```

The frontend's `SeedLoader` calls `POST /seed` once per browser session when Supabase is
configured. Default local accounts: `admin@roomsville.test` / `roomsville-admin` (main admin)
and `guest@roomsville.test` / `roomsville-guest` (guest with a saved address).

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
| `/` | Landing page |
| `/login` | Sign in / sign up / "Continue with demo account" |
| `/dashboard` | Overview: occupancy, arrivals/departures with check-in/out, 14-day forecast, recent bookings |
| `/dashboard/rooms` | Room inventory with category filters, search, add room |
| `/dashboard/rooms/$roomId` | Room details, gallery, facilities, schedule calendar (booked nights blocked), booking form, maintenance toggle |
| `/dashboard/bookings` | All bookings by status, inline status changes |
| `/dashboard/guests` | Guest directory with stays and lifetime spend, add guest |
| `/dashboard/design` | Design system: theme tokens, brand colour editor, toasts, shared components |

## Structure

```
src/
  router.tsx            route tree, guards, loaders (ensureQueryData)
  lib/api.ts            one Api interface, two backends: localStorage + Supabase
  lib/auth.ts           auth store (Supabase or local) + useAuth hook
  lib/queries.ts        TanStack Query options and mutations
  components/           UI kit, Calendar, room cards
  routes/               landing, login, dashboard/*
supabase/migrations/    schema, RLS policies, grants (timestamped)
supabase/seed.sql       demo data (no-op when hotels exist)
supabase/tests/         db-test.mjs (migration + RLS), api-test.mjs (Edge Function end-to-end)
supabase/functions/server/  Hono API (index.ts) + unit tests (index.test.ts)
```
