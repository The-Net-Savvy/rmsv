-- Stage 18.2: tenant isolation.
--
-- One central rule decides which hotels a staff member works on, and every staff policy and RPC already
-- goes through it (app.manages_hotel). It is rebuilt here on organizations and memberships:
--
--   a person manages a hotel when they are the super admin (main admin), or they are staff (an admins
--   row) with a membership in the hotel's organization that covers it: all_properties, or the hotel is
--   one of its membership_hotels.
--
-- So staff of one organization never see another organization's rooms, prices, bookings, guests,
-- payments, reviews, enquiries or notifications. Rules that use app.is_admin() always pair it with
-- app.manages_hotel, and earnings run as the caller (RLS), so they follow too.
--
--   • memberships.all_properties makes "every property" explicit. In 18.1 "no limit rows" meant every
--     property, so a manager whose only hotel was deleted would have widened to all of them; now losing
--     a limit can only narrow access.
--   • Staff management still writes admin_hotels until Stage 18.3 moves it to memberships; a trigger
--     keeps memberships in step meanwhile (hotel admins = managers limited to their hotels).
--   • Staff notifications use the same rule (app.user_manages_hotel).
--
-- Rollback: supabase/rollbacks/20261210140000_tenant_isolation.down.sql

alter table public.memberships add column all_properties boolean not null default true;
-- Memberships limited to some properties (the hotel admins moved over in 18.1) are not "all".
update public.memberships m set all_properties = false
where exists (select 1 from public.membership_hotels mh where mh.user_id = m.user_id and mh.organization_id = m.organization_id);

-- Does this person manage this hotel? (Server-side helper: also used for notification recipients.)
create function app.user_manages_hotel(p_user uuid, p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    exists (select 1 from public.admins a where a.id = p_user and a.role = 'main_admin')
    or exists (
      select 1
      from public.hotels h
      join public.memberships m on m.organization_id = h.organization_id and m.user_id = p_user
      join public.admins a on a.id = p_user
      where h.id = p_hotel
        and (m.all_properties
             or exists (select 1 from public.membership_hotels mh where mh.user_id = p_user and mh.hotel_id = h.id))
    )
  )
$$;
revoke all on function app.user_manages_hotel(uuid, uuid) from public, anon, authenticated;
grant execute on function app.user_manages_hotel(uuid, uuid) to service_role;

-- The central check every policy uses: same signature, new rule.
create or replace function app.manages_hotel(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.user_manages_hotel((select auth.uid()), hotel)
$$;

-- Staff notifications reach exactly the people who manage the hotel (no hotel: the super admins).
create or replace function app.notify_staff(p_kind text, p_hotel uuid, p_reference text, p_title text, p_body text, p_link text,
  p_source text, p_key text, p_meta jsonb default '{}')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare a record;
begin
  for a in
    select ad.id from public.admins ad
    where app.user_manages_hotel(ad.id, p_hotel)
      and coalesce((select s.enabled from public.staff_notification_settings s where s.admin_id = ad.id and s.kind = p_kind), true)
  loop
    perform app.notify(a.id, 'staff', p_kind, p_hotel, p_reference, p_title, p_body, p_link, p_source, p_key, p_meta);
  end loop;
end;
$$;

-- Until Stage 18.3, staff are still assigned hotels through admin_hotels (admin_set_staff); each
-- assignment is mirrored as a manager membership limited to that hotel, in the hotel's organization.
create function app.sync_membership_from_admin_hotels() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := coalesce(new.admin_id, old.admin_id);
  v_hotel uuid := coalesce(new.hotel_id, old.hotel_id);
  v_org uuid;
begin
  select organization_id into v_org from public.hotels where id = v_hotel;
  if v_org is null then
    return null; -- the hotel itself is being deleted; its limit rows go with it
  end if;
  if tg_op = 'INSERT' then
    insert into public.memberships (user_id, organization_id, role, all_properties)
    values (v_user, v_org, 'manager', false)
    on conflict (user_id, organization_id) do nothing;
    insert into public.membership_hotels (user_id, organization_id, hotel_id)
    values (v_user, v_org, v_hotel)
    on conflict do nothing;
  else
    delete from public.membership_hotels where user_id = v_user and hotel_id = v_hotel;
    -- A limited manager with no property left has nothing to do in that organization.
    delete from public.memberships m
    where m.user_id = v_user and m.organization_id = v_org and m.role = 'manager' and not m.all_properties
      and not exists (select 1 from public.membership_hotels mh where mh.user_id = v_user and mh.organization_id = v_org);
  end if;
  return null;
end;
$$;
revoke all on function app.sync_membership_from_admin_hotels() from public, anon, authenticated;
create trigger sync_membership after insert or delete on public.admin_hotels
  for each row execute function app.sync_membership_from_admin_hotels();

-- ---------------------------------------------------------------------------------------------------
-- The public catalogue is for visitors and guests, not for staff of other organizations.
-- ---------------------------------------------------------------------------------------------------
-- Active hotels, their room types, rooms, services, settings, amenities and approved reviews are public
-- so guests can browse. Staff sign in separately and use that session only in the dashboard, so with
-- these rules a staff token returns only what app.manages_hotel allows: a dashboard query never lists
-- another organization's rooms, prices or reviews (before this, /admin/rooms as a hotel admin also
-- listed every active hotel's rooms). Room photos and room amenities follow room_types already.
create function app.public_reader() returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.admins a where a.id = (select auth.uid()))
$$;
grant execute on function app.public_reader() to anon, authenticated, service_role;

drop policy "active hotels are public; staff see theirs" on public.hotels;
create policy "active hotels are public; staff see their own" on public.hotels
  for select to anon, authenticated using ((is_active and app.public_reader()) or app.manages_hotel(id));

drop policy "active room types are public; staff see theirs" on public.room_types;
create policy "active room types are public; staff see their own" on public.room_types
  for select to anon, authenticated
  using ((is_active and app.hotel_is_public(hotel_id) and app.public_reader()) or app.manages_hotel(hotel_id));

drop policy "active rooms are public; staff see theirs" on public.rooms;
create policy "active rooms are public; staff see their own" on public.rooms
  for select to anon, authenticated
  using ((is_active and app.hotel_is_public(hotel_id) and app.public_reader()) or app.manages_hotel(hotel_id));

drop policy "active services are public; staff see theirs" on public.services;
create policy "active services are public; staff see their own" on public.services
  for select to anon, authenticated
  using ((is_active and app.hotel_is_public(hotel_id) and app.public_reader()) or app.manages_hotel(hotel_id));

drop policy "hotel amenities follow hotel visibility" on public.hotel_amenities;
create policy "hotel amenities follow hotel visibility" on public.hotel_amenities
  for select to anon, authenticated using ((app.hotel_is_public(hotel_id) and app.public_reader()) or app.manages_hotel(hotel_id));

drop policy "settings follow hotel visibility" on public.hotel_settings;
create policy "settings follow hotel visibility" on public.hotel_settings
  for select to anon, authenticated using ((app.hotel_is_public(hotel_id) and app.public_reader()) or app.manages_hotel(hotel_id));

drop policy "approved reviews, your own, and your hotels' reviews" on public.reviews;
create policy "approved reviews, your own, and your hotels' reviews" on public.reviews
  for select to authenticated
  using ((status = 'approved' and app.public_reader()) or user_id = (select auth.uid()) or app.manages_hotel(hotel_id));
