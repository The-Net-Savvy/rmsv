-- Stage 5: hotel content model.
--   • hotels: featured flag, coordinates and Google Places data; only the main admin flips
--     is_active / is_featured; inactive hotels can't take new bookings (trigger).
--   • hotel_settings: per-hotel config (check-in/out times, child age rules, policies, extra JSON).
--   • rooms (the individual units of a room type): reopen date for maintenance; backfill so every
--     room type has at least one unit.
--   • room_type_images: ordered photos, either an external URL or a file in the room-images bucket.
--     Replaces room_types.images (backfilled, then dropped).
--   • lookup_lists / lookup_items: generic reference data (bed types, views, policies, …).
--   • Storage bucket room-images with policies scoped to the hotel in the object path.
-- Unique hotel and room-type names already exist (core schema: lower(name) unique indexes).
-- Every new table ships with RLS, policies and explicit grants (CLAUDE.md).

-- ===========================================================================
-- Hotels: featured, coordinates, place data
-- ===========================================================================

alter table public.hotels
  add column is_featured boolean not null default false,
  add column latitude numeric(9, 6) check (latitude between -90 and 90),
  add column longitude numeric(9, 6) check (longitude between -180 and 180),
  add column place_id text unique,
  add column formatted_address text,
  add constraint hotels_coordinates_together check ((latitude is null) = (longitude is null));

-- Featuring an inactive hotel would put a hidden hotel on the home page.
alter table public.hotels
  add constraint hotels_featured_must_be_active check (not is_featured or is_active);

-- Only the main admin decides which hotels are live or featured. Hotel admins can edit the rest.
-- (auth.uid() is null for the service role and for migrations/seed, which may change them.)
create function app.protect_hotel_flags() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if (new.is_active is distinct from old.is_active or new.is_featured is distinct from old.is_featured)
     and (select auth.uid()) is not null and not app.is_main_admin() then
    raise exception 'Only the main admin can activate, deactivate or feature a hotel' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger protect_hotel_flags before update on public.hotels
  for each row execute function app.protect_hotel_flags();

-- An inactive hotel takes no new bookings, and cancelled ones there can't be revived.
-- SQLSTATE RVH01 lets the API answer with a specific message.
create function app.check_hotel_bookable() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op = 'INSERT' or (new.status_id in (1, 2) and old.status_id not in (1, 2)))
     and not exists (select 1 from public.hotels where id = new.hotel_id and is_active) then
    raise exception 'Hotel % is not taking bookings', new.hotel_id using errcode = 'RVH01';
  end if;
  return new;
end;
$$;
create trigger check_hotel_bookable before insert or update of status_id on public.bookings
  for each row execute function app.check_hotel_bookable();

-- The listing view expands h.*, so it is rebuilt to include the new hotel columns.
drop view public.hotels_full;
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

revoke all on public.hotels_full from anon, authenticated;
grant select on public.hotels_full to anon, authenticated;
grant all on public.hotels_full to service_role;

-- ===========================================================================
-- Hotel settings (dynamic config)
-- ===========================================================================

create table public.hotel_settings (
  hotel_id uuid primary key references public.hotels (id) on delete cascade,
  check_in_time time not null default '15:00',
  check_out_time time not null default '11:00',
  -- Guests up to infant_max_age are infants (free); up to child_max_age they are children.
  infant_max_age smallint not null default 2 check (infant_max_age between 0 and 5),
  child_max_age smallint not null default 12 check (child_max_age between 1 and 17),
  min_check_in_age smallint not null default 18 check (min_check_in_age between 16 and 25),
  cancellation_policy text not null default '',
  house_rules text not null default '',
  pets_allowed boolean not null default false,
  smoking_allowed boolean not null default false,
  -- Anything a hotel needs that has no column yet; always a JSON object.
  extra jsonb not null default '{}' check (jsonb_typeof(extra) = 'object'),
  updated_at timestamptz not null default now(),
  check (infant_max_age < child_max_age)
);
create trigger set_updated_at before update on public.hotel_settings
  for each row execute function app.set_updated_at();

-- Every hotel always has a settings row: backfill, then create one with each new hotel.
insert into public.hotel_settings (hotel_id) select id from public.hotels on conflict do nothing;

create function app.create_hotel_settings() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  insert into public.hotel_settings (hotel_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
create trigger create_hotel_settings after insert on public.hotels
  for each row execute function app.create_hotel_settings();

alter table public.hotel_settings enable row level security;
create policy "settings follow hotel visibility" on public.hotel_settings
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
create policy "staff update their hotels' settings" on public.hotel_settings
  for update to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
-- Rows are created by the trigger above; there is no insert or delete for clients.

revoke all on public.hotel_settings from anon, authenticated;
grant select on public.hotel_settings to anon, authenticated;
grant update on public.hotel_settings to authenticated;
grant all on public.hotel_settings to service_role;

-- ===========================================================================
-- Room units: reopen date + backfill
-- ===========================================================================

alter table public.rooms
  add column reopens_on date,
  -- A reopen date only makes sense while the room is out of service.
  add constraint rooms_reopen_needs_maintenance check (reopens_on is null or status = 'maintenance');

-- Every room type gets at least one unit, so it can be booked once availability arrives.
-- Numbers continue after the hotel's highest numeric room number.
insert into public.rooms (hotel_id, room_type_id, room_number)
select rt.hotel_id, rt.id,
       (coalesce((select max(r.room_number::int) from public.rooms r
                  where r.hotel_id = rt.hotel_id and r.room_number ~ '^\d+$'), 100)
        + row_number() over (partition by rt.hotel_id order by rt.name))::text
from public.room_types rt
where not exists (select 1 from public.rooms r where r.room_type_id = rt.id);

-- ===========================================================================
-- Room type images
-- ===========================================================================

create table public.room_type_images (
  id uuid primary key default gen_random_uuid(),
  room_type_id uuid not null,
  hotel_id uuid not null,
  -- Either a file in the room-images bucket (storage_path) or an external URL.
  storage_path text unique,
  url text,
  alt text not null default '',
  sort_order smallint not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (room_type_id, hotel_id) references public.room_types (id, hotel_id) on delete cascade,
  check ((storage_path is null) <> (url is null)),
  -- Files live under <hotel_id>/<room_type_id>/…, which is what the bucket policies check.
  check (storage_path is null or storage_path like hotel_id::text || '/' || room_type_id::text || '/%')
);
create index room_type_images_order on public.room_type_images (room_type_id, sort_order);

insert into public.room_type_images (room_type_id, hotel_id, url, sort_order)
select rt.id, rt.hotel_id, img.url, img.n - 1
from public.room_types rt
cross join lateral unnest(rt.images) with ordinality as img(url, n);

alter table public.room_types drop column images;

alter table public.room_type_images enable row level security;
create policy "images follow room type visibility" on public.room_type_images
  for select to anon, authenticated using (
    exists (select 1 from public.room_types rt where rt.id = room_type_id));
create policy "staff manage their hotels' images" on public.room_type_images
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

revoke all on public.room_type_images from anon, authenticated;
grant select on public.room_type_images to anon, authenticated;
grant insert, update, delete on public.room_type_images to authenticated;
grant all on public.room_type_images to service_role;

-- ===========================================================================
-- Lookup lists (generic reference data)
-- ===========================================================================

create table public.lookup_lists (
  code text primary key check (code ~ '^[a-z][a-z0-9_]*$'),
  name text not null,
  description text not null default '',
  -- System lists are referenced by code in the app and can't be deleted.
  is_system boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.lookup_items (
  id uuid primary key default gen_random_uuid(),
  list_code text not null references public.lookup_lists (code) on delete cascade on update cascade,
  code text not null check (code ~ '^[a-z0-9][a-z0-9_-]*$'),
  label text not null check (length(trim(label)) > 0),
  sort_order smallint not null default 0,
  is_active boolean not null default true,
  meta jsonb not null default '{}' check (jsonb_typeof(meta) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (list_code, code)
);
create unique index lookup_items_label_unique on public.lookup_items (list_code, lower(label));
create trigger set_updated_at before update on public.lookup_items
  for each row execute function app.set_updated_at();

alter table public.lookup_lists enable row level security;
alter table public.lookup_items enable row level security;
create policy "lookup lists are public" on public.lookup_lists
  for select to anon, authenticated using (true);
create policy "main admin manages lookup lists" on public.lookup_lists
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
create policy "active lookup items are public; staff see all" on public.lookup_items
  for select to anon, authenticated using (is_active or app.is_admin());
create policy "main admin manages lookup items" on public.lookup_items
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

-- System lists can't be deleted (their items can).
create function app.protect_system_lists() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if old.is_system then
    raise exception 'The "%" list is used by the app and cannot be deleted', old.code using errcode = '42501';
  end if;
  return old;
end;
$$;
create trigger protect_system_lists before delete on public.lookup_lists
  for each row execute function app.protect_system_lists();

revoke all on public.lookup_lists, public.lookup_items from anon, authenticated;
grant select on public.lookup_lists, public.lookup_items to anon, authenticated;
grant insert, update, delete on public.lookup_lists, public.lookup_items to authenticated;
grant all on public.lookup_lists, public.lookup_items to service_role;

-- The lists themselves are app structure, so they ship with the schema (items come from seed.sql).
insert into public.lookup_lists (code, name, description, is_system) values
  ('bed_types', 'Bed types', 'Bed layouts offered when describing a room type.', true),
  ('room_views', 'Room views', 'What a room looks out on.', true),
  ('cancellation_policies', 'Cancellation policies', 'Standard policy texts a hotel can pick from.', true),
  ('service_categories', 'Service categories', 'Groups for extra services (food, transport, wellness).', true)
on conflict do nothing;

-- ===========================================================================
-- Storage: room-images bucket
-- ===========================================================================

-- Public read (photos appear on the public site); 5 MB images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('room-images', 'room-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The first folder of an object's path is its hotel id. Anything else is not a valid hotel.
create function app.hotel_from_path(object_name text) returns uuid
  language plpgsql immutable set search_path = '' as $$
begin
  return split_part(object_name, '/', 1)::uuid;
exception when invalid_text_representation then
  return null;
end;
$$;
grant execute on function app.hotel_from_path(text) to anon, authenticated, service_role;

create policy "room images are public" on storage.objects
  for select to anon, authenticated using (bucket_id = 'room-images');
create policy "staff upload their hotels' room images" on storage.objects
  for insert to authenticated with check (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
create policy "staff replace their hotels' room images" on storage.objects
  for update to authenticated
  using (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)))
  with check (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
create policy "staff delete their hotels' room images" on storage.objects
  for delete to authenticated using (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
