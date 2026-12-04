# Roomsville — hotel management

A hotel management app built from the "beautiful place" travel concept: landing page, demo auth, and a staff dashboard for rooms, availability, bookings and guests.

**Stack:** React 19 · Vite · TanStack Router (code-based routes with auth guards) · TanStack Query · Supabase (Auth + Postgres) · Tailwind CSS v4 · lucide icons

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

With no `.env`, the app runs in **local demo mode**: any email/password signs in, and data (seeded rooms, guests, bookings) is kept in `localStorage`. Use "Reset demo data" in the sidebar to start over.

## Connect Supabase

1. Create a Supabase project.
2. Open **SQL Editor**, paste `supabase/schema.sql`, run it. (Already ran an older copy? Run `supabase/migrations/001_room_beds_and_times.sql` instead to add the newer room columns.) It creates the tables, RLS policies (any signed-in user = staff), a no-double-booking exclusion constraint, and seed data.
3. In **Authentication → Providers → Email**, turn off "Confirm email" so the one-click demo account can be created on first use (or create `demo@roomsville.app` yourself).
4. `cp .env.example .env` and fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
5. Restart `npm run dev`. The sidebar shows "Supabase connected".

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

## Structure

```
src/
  router.tsx            route tree, guards, loaders (ensureQueryData)
  lib/api.ts            one Api interface, two backends: localStorage + Supabase
  lib/auth.ts           auth store (Supabase or local) + useAuth hook
  lib/queries.ts        TanStack Query options and mutations
  components/           UI kit, Calendar, room cards
  routes/               landing, login, dashboard/*
supabase/schema.sql     schema, RLS, seed
```
