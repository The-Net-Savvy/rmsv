-- RV-2 · Core schema: multi-hotel model, bookings, reviews, wishlists.
-- Tables, then RLS helpers, policies and explicit grants for every table (same migration, per CLAUDE.md).

create extension if not exists btree_gist with schema extensions;

-- Helpers that RLS policies call. Kept out of `public` so PostgREST doesn't expose them.
create schema if not exists app;

-- ---------------------------------------------------------------------------
-- Enums and reference data
-- ---------------------------------------------------------------------------

create type public.admin_role as enum ('main_admin', 'hotel_admin');
create type public.room_status as enum ('available', 'maintenance');
create type public.guest_tier as enum ('member', 'superstar');
create type public.service_pricing as enum ('per_booking', 'per_night', 'per_guest', 'per_guest_night');
create type public.amenity_scope as enum ('hotel', 'room', 'both');

create table public.reservation_statuses (
  id smallint primary key,
  code text not null unique,
  label text not null,
  -- true when a booking in this status occupies its room's dates
  blocks_inventory boolean not null
);

insert into public.reservation_statuses (id, code, label, blocks_inventory) values
  (1, 'pending',   'Pending hold', true),
  (2, 'confirmed', 'Confirmed',    true),
  (3, 'completed', 'Completed',    true),
  (4, 'cancelled', 'Cancelled',    false),
  (5, 'failed',    'Failed',       false),
  (7, 'expired',   'Expired',      false);

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------

-- Customer profile, one per auth user who signs up as a guest.
create table public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '',
  phone text,
  address_line text,
  city text,
  state text,
  postal_code text,
  country text,
  tier public.guest_tier not null default 'member',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Staff. main_admin sees every hotel; hotel_admin only the hotels in admin_hotels.
create table public.admins (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role public.admin_role not null default 'hotel_admin',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Hotels and inventory
-- ---------------------------------------------------------------------------

create table public.hotels (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null,
  description text not null default '',
  address text not null default '',
  city text not null,
  country text not null,
  star_rating smallint check (star_rating between 1 and 5),
  cover_image text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index hotels_name_key on public.hotels (lower(name));

create table public.admin_hotels (
  admin_id uuid not null references public.admins (id) on delete cascade,
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (admin_id, hotel_id)
);
create index admin_hotels_hotel_idx on public.admin_hotels (hotel_id);

create table public.room_types (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  name text not null,
  description text not null default '',
  base_price numeric(10, 2) not null check (base_price >= 0),
  max_adults smallint not null default 2 check (max_adults >= 1),
  max_children smallint not null default 0 check (max_children >= 0),
  beds text,
  size_sqm smallint check (size_sqm > 0),
  images text[] not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- lets rooms/bookings reference (id, hotel_id) so a row can't point at another hotel's room type
  unique (id, hotel_id)
);
create unique index room_types_hotel_name_key on public.room_types (hotel_id, lower(name));

-- Physical rooms (units) of a room type.
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null,
  room_type_id uuid not null,
  room_number text not null,
  floor smallint,
  status public.room_status not null default 'available',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (room_type_id, hotel_id) references public.room_types (id, hotel_id) on delete cascade,
  unique (hotel_id, room_number),
  unique (id, hotel_id)
);
create index rooms_room_type_idx on public.rooms (room_type_id);

-- Dates a room can't be sold (renovation, owner use…). ends_on is exclusive.
create table public.room_blocks (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null,
  room_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  reason text not null default '',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (room_id, hotel_id) references public.rooms (id, hotel_id) on delete cascade,
  check (ends_on > starts_on),
  constraint room_blocks_no_overlap exclude using gist (
    room_id with =, daterange(starts_on, ends_on, '[)') with &&
  )
);
create index room_blocks_hotel_idx on public.room_blocks (hotel_id);

-- ---------------------------------------------------------------------------
-- Amenities and services
-- ---------------------------------------------------------------------------

create table public.amenities (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9-]+$'),
  name text not null,
  icon text not null default 'sparkles',
  scope public.amenity_scope not null default 'both',
  sort_order smallint not null default 0,
  created_at timestamptz not null default now()
);

create table public.hotel_amenities (
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  amenity_id uuid not null references public.amenities (id) on delete cascade,
  primary key (hotel_id, amenity_id)
);
create index hotel_amenities_amenity_idx on public.hotel_amenities (amenity_id);

create table public.room_type_amenities (
  room_type_id uuid not null references public.room_types (id) on delete cascade,
  amenity_id uuid not null references public.amenities (id) on delete cascade,
  primary key (room_type_id, amenity_id)
);
create index room_type_amenities_amenity_idx on public.room_type_amenities (amenity_id);

-- Optional extras a guest can add to a booking (airport pickup, breakfast…).
create table public.services (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  name text not null,
  description text not null default '',
  price numeric(10, 2) not null check (price >= 0),
  pricing public.service_pricing not null default 'per_booking',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, hotel_id)
);
create unique index services_hotel_name_key on public.services (hotel_id, lower(name));

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique
    default 'RV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  hotel_id uuid not null,
  room_id uuid not null,
  -- null for guest checkout (no account); contact details are always stored on the booking
  user_id uuid references public.users (id) on delete set null,
  guest_name text not null check (length(trim(guest_name)) > 0),
  guest_email text not null check (guest_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  guest_phone text,
  check_in date not null,
  check_out date not null,
  adults smallint not null default 1 check (adults >= 1),
  children smallint not null default 0 check (children >= 0),
  status_id smallint not null default 1 references public.reservation_statuses (id),
  total numeric(10, 2) not null default 0 check (total >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  notes text,
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (room_id, hotel_id) references public.rooms (id, hotel_id),
  check (check_out > check_in),
  -- One room can't hold two active bookings for the same night.
  -- Active = pending hold, confirmed or completed (see reservation_statuses.blocks_inventory).
  constraint bookings_no_overlap exclude using gist (
    room_id with =, daterange(check_in, check_out, '[)') with &&
  ) where (status_id in (1, 2, 3))
);
create index bookings_user_idx on public.bookings (user_id);
create index bookings_hotel_dates_idx on public.bookings (hotel_id, check_in, check_out);
create index bookings_status_idx on public.bookings (status_id);
create index bookings_guest_email_idx on public.bookings (lower(guest_email));

create table public.booking_services (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  service_id uuid not null references public.services (id),
  quantity smallint not null default 1 check (quantity >= 1),
  -- price at the time of booking, so later price changes don't rewrite history
  unit_price numeric(10, 2) not null check (unit_price >= 0),
  total numeric(10, 2) not null check (total >= 0),
  created_at timestamptz not null default now(),
  unique (booking_id, service_id)
);
create index booking_services_service_idx on public.booking_services (service_id);

-- ---------------------------------------------------------------------------
-- Reviews and wishlists
-- ---------------------------------------------------------------------------

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings (id) on delete cascade,
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  title text not null default '',
  body text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index reviews_hotel_idx on public.reviews (hotel_id);
create index reviews_user_idx on public.reviews (user_id);

create table public.wishlists (
  user_id uuid not null references public.users (id) on delete cascade,
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, hotel_id)
);
create index wishlists_hotel_idx on public.wishlists (hotel_id);

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------

create function app.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['users', 'admins', 'hotels', 'room_types', 'rooms', 'services', 'bookings', 'reviews'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function app.set_updated_at()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- hotels_full: hotel + rating summary + price range, for listings.
-- security_invoker so callers only see what their own RLS allows.
-- ---------------------------------------------------------------------------

create view public.hotels_full with (security_invoker = true) as
select
  h.*,
  r.rating,
  coalesce(r.review_count, 0) as review_count,
  p.min_price,
  p.max_price,
  coalesce(p.room_type_count, 0) as room_type_count
from public.hotels h
left join lateral (
  select round(avg(rv.rating)::numeric, 1) as rating, count(*)::int as review_count
  from public.reviews rv
  where rv.hotel_id = h.id
) r on true
left join lateral (
  select min(rt.base_price) as min_price, max(rt.base_price) as max_price, count(*)::int as room_type_count
  from public.room_types rt
  where rt.hotel_id = h.id and rt.is_active
) p on true;

-- ===========================================================================
-- Row level security
-- ===========================================================================

-- Helper predicates. SECURITY DEFINER so they can read admins/hotels without
-- tripping those tables' own policies (which would recurse).

create function app.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where id = (select auth.uid()))
$$;

create function app.is_main_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where id = (select auth.uid()) and role = 'main_admin')
$$;

-- True for a main admin, or a hotel admin assigned to this hotel.
create function app.manages_hotel(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.admins a
    where a.id = (select auth.uid())
      and (a.role = 'main_admin'
           or exists (select 1 from public.admin_hotels ah where ah.admin_id = a.id and ah.hotel_id = hotel))
  )
$$;

-- True when guests may see the hotel (it exists and is active).
create function app.hotel_is_public(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels where id = hotel and is_active)
$$;

grant usage on schema app to anon, authenticated, service_role;
grant execute on all functions in schema app to anon, authenticated, service_role;

-- Customers may edit their own profile but not their tier.
create function app.protect_user_tier() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.tier is distinct from old.tier and (select auth.uid()) is not null and not app.is_admin() then
    raise exception 'Only staff can change a guest''s tier' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger protect_user_tier before update on public.users
  for each row execute function app.protect_user_tier();

alter table public.reservation_statuses enable row level security;
alter table public.users enable row level security;
alter table public.admins enable row level security;
alter table public.admin_hotels enable row level security;
alter table public.hotels enable row level security;
alter table public.room_types enable row level security;
alter table public.rooms enable row level security;
alter table public.room_blocks enable row level security;
alter table public.amenities enable row level security;
alter table public.hotel_amenities enable row level security;
alter table public.room_type_amenities enable row level security;
alter table public.services enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_services enable row level security;
alter table public.reviews enable row level security;
alter table public.wishlists enable row level security;

-- reservation_statuses: reference data, readable by everyone, changed only by migrations.
create policy "statuses are public" on public.reservation_statuses
  for select to anon, authenticated using (true);

-- users
create policy "users read own profile; staff read their guests" on public.users
  for select to authenticated using (
    id = (select auth.uid())
    or app.is_main_admin()
    or (app.is_admin() and exists (
      select 1 from public.bookings b where b.user_id = users.id and app.manages_hotel(b.hotel_id)))
  );
create policy "users create own profile" on public.users
  for insert to authenticated with check (id = (select auth.uid()));
create policy "users update own profile" on public.users
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "main admin updates any profile" on public.users
  for update to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

-- admins / admin_hotels: only a main admin manages staff.
create policy "admins read self; main admin reads all" on public.admins
  for select to authenticated using (id = (select auth.uid()) or app.is_main_admin());
create policy "main admin manages admins" on public.admins
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

create policy "admins read own hotel scope; main admin reads all" on public.admin_hotels
  for select to authenticated using (admin_id = (select auth.uid()) or app.is_main_admin());
create policy "main admin manages hotel scope" on public.admin_hotels
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

-- hotels
create policy "active hotels are public; staff see theirs" on public.hotels
  for select to anon, authenticated using (is_active or app.manages_hotel(id));
create policy "main admin creates hotels" on public.hotels
  for insert to authenticated with check (app.is_main_admin());
create policy "staff update their hotels" on public.hotels
  for update to authenticated using (app.manages_hotel(id)) with check (app.manages_hotel(id));
create policy "main admin deletes hotels" on public.hotels
  for delete to authenticated using (app.is_main_admin());

-- room_types / rooms / services: public when active in an active hotel; staff manage their hotels.
create policy "active room types are public; staff see theirs" on public.room_types
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
create policy "staff manage room types" on public.room_types
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

create policy "active rooms are public; staff see theirs" on public.rooms
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
create policy "staff manage rooms" on public.rooms
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

create policy "active services are public; staff see theirs" on public.services
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
create policy "staff manage services" on public.services
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

-- room_blocks: staff only. Guests learn about blocked dates through availability RPCs (Stage 8).
create policy "staff manage room blocks" on public.room_blocks
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

-- amenities: lookup list, public read, main admin edits.
create policy "amenities are public" on public.amenities
  for select to anon, authenticated using (true);
create policy "main admin manages amenities" on public.amenities
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

create policy "hotel amenities follow hotel visibility" on public.hotel_amenities
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
create policy "staff manage hotel amenities" on public.hotel_amenities
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

-- Visibility follows room_types' own policy via the subquery.
create policy "room type amenities follow room type visibility" on public.room_type_amenities
  for select to anon, authenticated using (
    exists (select 1 from public.room_types rt where rt.id = room_type_id));
create policy "staff manage room type amenities" on public.room_type_amenities
  for all to authenticated
  using (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.manages_hotel(rt.hotel_id)))
  with check (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.manages_hotel(rt.hotel_id)));

-- bookings: a guest sees their own; staff see their hotels'. Guests may only create
-- pending holds for themselves; status changes, check-in etc. are staff-only.
-- (Guest checkout without an account goes through the Edge Function in Stage 9.)
create policy "guests read own bookings; staff read their hotels'" on public.bookings
  for select to authenticated using (user_id = (select auth.uid()) or app.manages_hotel(hotel_id));
create policy "guests create own pending bookings" on public.bookings
  for insert to authenticated with check (
    user_id = (select auth.uid()) and status_id = 1 and app.hotel_is_public(hotel_id)
    and checked_in_at is null and checked_out_at is null);
create policy "staff create bookings for their hotels" on public.bookings
  for insert to authenticated with check (app.manages_hotel(hotel_id));
create policy "staff update their hotels' bookings" on public.bookings
  for update to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

-- booking_services: visibility follows the parent booking.
create policy "booking services follow booking visibility" on public.booking_services
  for select to authenticated using (exists (select 1 from public.bookings b where b.id = booking_id));
create policy "guests add services to own pending bookings" on public.booking_services
  for insert to authenticated with check (exists (
    select 1 from public.bookings b
    where b.id = booking_id and b.user_id = (select auth.uid()) and b.status_id = 1));
create policy "staff manage booking services" on public.booking_services
  for all to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id and app.manages_hotel(b.hotel_id)))
  with check (exists (select 1 from public.bookings b where b.id = booking_id and app.manages_hotel(b.hotel_id)));

-- reviews: public read (moderation arrives in Stage 12). Only the guest of a completed
-- stay at that hotel can write one, once per booking (booking_id is unique).
create policy "reviews are public" on public.reviews
  for select to anon, authenticated using (true);
create policy "guests review their completed stays" on public.reviews
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.bookings b
      where b.id = booking_id and b.user_id = (select auth.uid())
        and b.hotel_id = reviews.hotel_id and b.status_id = 3));
create policy "guests edit own reviews" on public.reviews
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.bookings b
      where b.id = booking_id and b.user_id = (select auth.uid())
        and b.hotel_id = reviews.hotel_id and b.status_id = 3));
create policy "guests delete own reviews; staff remove reviews of their hotels" on public.reviews
  for delete to authenticated using (user_id = (select auth.uid()) or app.manages_hotel(hotel_id));

-- wishlists: strictly personal.
create policy "users manage own wishlist" on public.wishlists
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ===========================================================================
-- Grants. Supabase's default privileges hand every new table to anon and
-- authenticated; revoke that and grant exactly what the policies above need.
-- ===========================================================================

revoke all on
  public.reservation_statuses, public.users, public.admins, public.admin_hotels, public.hotels,
  public.room_types, public.rooms, public.room_blocks, public.amenities, public.hotel_amenities,
  public.room_type_amenities, public.services, public.bookings, public.booking_services,
  public.reviews, public.wishlists, public.hotels_full
from anon, authenticated;

-- anon: read-only browsing of public data
grant select on
  public.reservation_statuses, public.hotels, public.room_types, public.rooms, public.amenities,
  public.hotel_amenities, public.room_type_amenities, public.services, public.reviews, public.hotels_full
to anon;

-- authenticated: reads everywhere (rows filtered by RLS) and the writes policies allow
grant select on
  public.reservation_statuses, public.users, public.admins, public.admin_hotels, public.hotels,
  public.room_types, public.rooms, public.room_blocks, public.amenities, public.hotel_amenities,
  public.room_type_amenities, public.services, public.bookings, public.booking_services,
  public.reviews, public.wishlists, public.hotels_full
to authenticated;
grant insert, update on public.users to authenticated;
grant insert, update, delete on public.admins, public.hotels, public.room_types, public.rooms,
  public.room_blocks, public.amenities, public.services, public.booking_services, public.reviews
to authenticated;
grant insert, delete on public.admin_hotels, public.hotel_amenities, public.room_type_amenities, public.wishlists
to authenticated;
grant insert, update on public.bookings to authenticated;

-- service_role: Edge Functions and the /seed endpoint (bypasses RLS)
grant all on
  public.reservation_statuses, public.users, public.admins, public.admin_hotels, public.hotels,
  public.room_types, public.rooms, public.room_blocks, public.amenities, public.hotel_amenities,
  public.room_type_amenities, public.services, public.bookings, public.booking_services,
  public.reviews, public.wishlists, public.hotels_full
to service_role;
