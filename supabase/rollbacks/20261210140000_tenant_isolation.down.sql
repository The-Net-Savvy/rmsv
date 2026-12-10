-- Rollback for supabase/migrations/20261210140000_tenant_isolation.sql (Stage 18.2).
--
--   psql "<connection string>" -f supabase/rollbacks/20261210140000_tenant_isolation.down.sql
--   supabase migration repair --status reverted 20261210140000
--
-- Staff access goes back to the pre-18.2 rule (main admin, or a hotel admin assigned the hotel in
-- admin_hotels). Memberships stay as they are; only the all_properties flag is dropped.

begin;

drop trigger if exists sync_membership on public.admin_hotels;
drop function if exists app.sync_membership_from_admin_hotels();

create or replace function app.manages_hotel(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.admins a
    where a.id = (select auth.uid())
      and (a.role = 'main_admin'
           or exists (select 1 from public.admin_hotels ah where ah.admin_id = a.id and ah.hotel_id = hotel))
  )
$$;

create or replace function app.notify_staff(p_kind text, p_hotel uuid, p_reference text, p_title text, p_body text, p_link text,
  p_source text, p_key text, p_meta jsonb default '{}')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare a record;
begin
  for a in
    select ad.id from public.admins ad
    where (ad.role = 'main_admin' or exists (select 1 from public.admin_hotels ah where ah.admin_id = ad.id and ah.hotel_id = p_hotel))
      and coalesce((select s.enabled from public.staff_notification_settings s where s.admin_id = ad.id and s.kind = p_kind), true)
  loop
    perform app.notify(a.id, 'staff', p_kind, p_hotel, p_reference, p_title, p_body, p_link, p_source, p_key, p_meta);
  end loop;
end;
$$;

-- Public catalogue rules as they were (staff of any hotel could read every active hotel's catalogue).
drop policy if exists "active hotels are public; staff see their own" on public.hotels;
create policy "active hotels are public; staff see theirs" on public.hotels
  for select to anon, authenticated using (is_active or app.manages_hotel(id));
drop policy if exists "active room types are public; staff see their own" on public.room_types;
create policy "active room types are public; staff see theirs" on public.room_types
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
drop policy if exists "active rooms are public; staff see their own" on public.rooms;
create policy "active rooms are public; staff see theirs" on public.rooms
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
drop policy if exists "active services are public; staff see their own" on public.services;
create policy "active services are public; staff see theirs" on public.services
  for select to anon, authenticated using ((is_active and app.hotel_is_public(hotel_id)) or app.manages_hotel(hotel_id));
drop policy if exists "hotel amenities follow hotel visibility" on public.hotel_amenities;
create policy "hotel amenities follow hotel visibility" on public.hotel_amenities
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
drop policy if exists "settings follow hotel visibility" on public.hotel_settings;
create policy "settings follow hotel visibility" on public.hotel_settings
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
drop policy if exists "approved reviews, your own, and your hotels' reviews" on public.reviews;
create policy "approved reviews, your own, and your hotels' reviews" on public.reviews
  for select to authenticated using (status = 'approved' or user_id = (select auth.uid()) or app.manages_hotel(hotel_id));
drop function if exists app.public_reader();

drop function if exists app.user_manages_hotel(uuid, uuid);
alter table public.memberships drop column if exists all_properties;

commit;
