-- Rollback for supabase/migrations/20261210160000_roles.sql (Stage 18.3).
--
--   psql "<connection string>" -f supabase/rollbacks/20261210160000_roles.down.sql
--   supabase migration repair --status reverted 20261210160000
--
-- Every staff member with a membership gets back what any role had in 18.2 (front desk can edit again).
-- Memberships stay as they are. People added to the team after 18.3 keep their memberships, so they keep
-- their access; the 18.2 bridge from admin_hotels comes back for staff added the old way.

begin;

drop function if exists public.admin_remove_member(uuid, uuid);
drop function if exists public.admin_set_member(uuid, uuid, public.org_role, boolean, uuid[], text);

-- The team functions as Stage 14b wrote them.
create or replace function public.admin_staff_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_main boolean := app.is_main_admin();
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the team' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(row_to_json(s) order by s.role, lower(s.full_name), s.email)
    from (
      select a.id, a.email, a.full_name, a.role, a.created_at,
             (a.id = v_me) as is_me,
             u.last_sign_in_at,
             (u.last_sign_in_at is null) as invite_pending,
             u.invited_at,
             coalesce((select array_agg(h.hotel_id order by h.hotel_id) from public.admin_hotels h
                       where h.admin_id = a.id and (v_main or app.manages_hotel(h.hotel_id))), '{}') as hotel_ids
      from public.admins a
      left join auth.users u on u.id = a.id
      where v_main or a.id = v_me or a.role = 'main_admin'
         or exists (select 1 from public.admin_hotels h where h.admin_id = a.id and app.manages_hotel(h.hotel_id))
    ) s
  ), '[]'::jsonb);
end;
$$;

create or replace function public.admin_set_staff(p_admin uuid, p_role public.admin_role, p_hotels uuid[] default '{}',
                                       p_full_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_email text;
  v_hotels uuid[] := coalesce((select array_agg(distinct h) from unnest(coalesce(p_hotels, '{}')) h), '{}');
  v_existing public.admins;
  v_name text := nullif(trim(coalesce(p_full_name, '')), '');
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin is null or p_role is null then
    raise exception 'Choose the person and their role' using errcode = '22023';
  end if;
  if v_name is not null and length(v_name) > 120 then
    raise exception 'The name can be at most 120 characters' using errcode = '22023';
  end if;
  select email into v_email from auth.users where id = p_admin;
  if v_email is null then
    raise exception 'There is no account with that id' using errcode = 'P0002';
  end if;
  if app.is_guest_account(p_admin) then
    raise exception '% is a guest account: staff need their own work email', v_email using errcode = 'RVS01';
  end if;

  select * into v_existing from public.admins where id = p_admin;
  if p_admin = v_me and v_existing.role is distinct from p_role then
    raise exception 'You can''t change your own role: ask another main admin' using errcode = 'RVS02';
  end if;

  if p_role = 'hotel_admin' then
    if cardinality(v_hotels) = 0 then
      raise exception 'A hotel admin needs at least one hotel' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(v_hotels) h where not exists (select 1 from public.hotels x where x.id = h)) then
      raise exception 'One of those hotels does not exist' using errcode = 'P0002';
    end if;
  else
    v_hotels := '{}'; -- a main admin manages every hotel
  end if;

  if v_existing.id is null then
    insert into public.admins (id, email, full_name, role, invited_by)
    values (p_admin, v_email, coalesce(v_name, split_part(v_email, '@', 1)), p_role, v_me);
  else
    update public.admins
    set role = p_role, full_name = coalesce(v_name, full_name), email = v_email, updated_at = now()
    where id = p_admin;
  end if;

  delete from public.admin_hotels where admin_id = p_admin and not (hotel_id = any (v_hotels));
  insert into public.admin_hotels (admin_id, hotel_id)
  select p_admin, h from unnest(v_hotels) h
  on conflict do nothing;

  return (select row_to_json(s)::jsonb from (
    select a.id, a.email, a.full_name, a.role, a.created_at, (a.id = v_me) as is_me,
           v_existing.id is null as created,
           coalesce((select array_agg(h.hotel_id order by h.hotel_id) from public.admin_hotels h where h.admin_id = a.id), '{}') as hotel_ids
    from public.admins a where a.id = p_admin) s);
end;
$$;

-- admin_remove_staff as Stage 14b wrote it.
create or replace function public.admin_remove_staff(p_admin uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin = (select auth.uid()) then
    raise exception 'You can''t remove yourself: ask another main admin' using errcode = 'RVS02';
  end if;
  delete from public.admins where id = p_admin;
  if not found then
    raise exception 'That person is not on the team' using errcode = 'P0002';
  end if;
end;
$$;

drop function if exists app.staff_json(uuid, uuid);

-- The 18.2 bridge.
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

alter table public.memberships drop constraint if exists memberships_owner_all_properties;
drop trigger if exists keep_an_owner on public.memberships;
drop function if exists app.keep_an_owner();

-- Earnings: the report goes back to being the public function.
drop function if exists public.admin_earnings(date, date, uuid);
alter function app.earnings_report(date, date, uuid) rename to admin_earnings;
alter function app.admin_earnings(date, date, uuid) set schema public;
revoke all on function public.admin_earnings(date, date, uuid) from public, anon;
grant execute on function public.admin_earnings(date, date, uuid) to authenticated, service_role;

-- Catalogue writes: any staff member of the hotel again.
drop policy if exists "owners and managers update their hotels" on public.hotels;
create policy "staff update their hotels" on public.hotels
  for update to authenticated using (app.manages_hotel(id)) with check (app.manages_hotel(id));
drop policy if exists "owners and managers manage room types" on public.room_types;
create policy "staff manage room types" on public.room_types
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers manage rooms" on public.rooms;
create policy "staff manage rooms" on public.rooms
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers manage services" on public.services;
create policy "staff manage services" on public.services
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "staff see their hotels' room blocks" on public.room_blocks;
drop policy if exists "owners and managers manage room blocks" on public.room_blocks;
create policy "staff manage room blocks" on public.room_blocks
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers manage hotel amenities" on public.hotel_amenities;
create policy "staff manage hotel amenities" on public.hotel_amenities
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers manage room type amenities" on public.room_type_amenities;
create policy "staff manage room type amenities" on public.room_type_amenities
  for all to authenticated
  using (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.manages_hotel(rt.hotel_id)))
  with check (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.manages_hotel(rt.hotel_id)));
drop policy if exists "owners and managers update their hotels' settings" on public.hotel_settings;
create policy "staff update their hotels' settings" on public.hotel_settings
  for update to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers manage their hotels' images" on public.room_type_images;
create policy "staff manage their hotels' images" on public.room_type_images
  for all to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "owners and managers upload room images" on storage.objects;
create policy "staff upload their hotels' room images" on storage.objects
  for insert to authenticated with check (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
drop policy if exists "owners and managers replace room images" on storage.objects;
create policy "staff replace their hotels' room images" on storage.objects
  for update to authenticated
  using (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)))
  with check (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
drop policy if exists "owners and managers delete room images" on storage.objects;
create policy "staff delete their hotels' room images" on storage.objects
  for delete to authenticated using (bucket_id = 'room-images' and app.manages_hotel(app.hotel_from_path(name)));
drop policy if exists "owners and managers moderate reviews" on public.reviews;
create policy "staff moderate reviews of their hotels" on public.reviews
  for update to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));
drop policy if exists "guests delete own reviews; owners and managers remove reviews" on public.reviews;
create policy "guests delete own reviews; staff remove reviews of their hotels" on public.reviews
  for delete to authenticated using (user_id = (select auth.uid()) or app.manages_hotel(hotel_id));

drop function if exists app.owns_organization(uuid);
drop function if exists app.edits_hotel(uuid);
create or replace function app.user_manages_hotel(p_user uuid, p_hotel uuid) returns boolean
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
drop function if exists app.user_hotel_role(uuid, uuid);

commit;
